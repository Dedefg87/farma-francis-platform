/**
 * Mobile Sync Queue - Sincroniza mensagens enviadas do celular (fromMe)
 *
 * IMPORTANTE: Esta fila processa jobs em background SEM bloquear o webhook
 */
import { getDb } from "../db";
import { conversations, conversationMessages, customers, integrationSettings, messages } from "../../drizzle/schema";
import { eq, and, or, sql, gte, desc } from "drizzle-orm";
import { generatePhoneVariants } from "../utils/phone";

import { sseManager, EVENTS } from "../_core/sse";

interface MobileSyncJob {
  id: string;
  remoteJid: string; // Número do cliente (destinatário)
  messageId: string;
  messageText?: string | null;
  caption?: string | null;
  messageType?: string | null;
  mediaUrl?: string | null;
  mimeType?: string | null;
  messageTimestamp: number;
  fileName?: string | null;
  fromMe?: boolean; // true = mensagem enviada pelo próprio WhatsApp/atendente (não é inbound)
  instanceName?: string | null; // Instância Evolution que enviou a mensagem (roteamento multi-instância)
  mediaKey?: string | null; // Chave de mídia para download autenticado (quando não há URL)
  directPath?: string | null; // Caminho direto para download autenticado
}

// Fila simples em memória (Railway roda instância única)
const queue: MobileSyncJob[] = [];
let isProcessing = false;

/**
 * Adiciona job na fila
 */
export function enqueueMobileSyncJob(job: Omit<MobileSyncJob, "id">) {
  const jobWithId: MobileSyncJob = {
    ...job,
    id: `mobile-sync-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
  };

  queue.push(jobWithId);

  // Log mínimo (apenas em debug, senão count pro CI)
  if (queue.length % 10 === 0) {
    console.log("[MobileSync] Queue size:", queue.length);
  }

  // Processar assíncrono sem await
  if (!isProcessing) {
    setImmediate(processQueue);
  }
}

/**
 * Processador da fila
 */
async function processQueue() {
  if (isProcessing || queue.length === 0) return;

  isProcessing = true;

  try {
    while (queue.length > 0) {
      const job = queue.shift();
      if (!job) continue;

      try {
        await processMobileSyncJob(job);
        // Log de sucesso a cada 10 jobs para não sobrecarregar
        if (Math.random() < 0.1) {
          console.log("[MobileSync] Job processed:", job.id, "queue remaining:", queue.length);
        }
      } catch (error) {
        // Log mínimo, não quebra
        const anyErr = error as any;
        console.error(
          "[MobileSync] Job failed:",
          job.id,
          anyErr?.message,
          "| cause:",
          anyErr?.cause?.message || anyErr?.code || ""
        );
        // Job é descartado (não reenfileiramos para evitar loop)
      }
    }
  } finally {
    isProcessing = false;
  }
}

/**
 * Executa um job de sync
 */
async function processMobileSyncJob(job: MobileSyncJob) {
  const db = await getDb();
  if (!db) {
    console.error("[MobileSync] DB not available for job:", job.id);
    return;
  }

  // Converter remoteJid para número do cliente
  const customerPhone = normalizeInboundNumber(job.remoteJid);
  if (!customerPhone) {
    console.error("[MobileSync] Failed to normalize phone from:", job.remoteJid);
    return;
  }

  // Buscar cliente com busca flexível (com/sem nono)
  const phoneVariants = generatePhoneVariants(customerPhone);
  const phoneCondition = phoneVariants.length > 1
    ? or(...phoneVariants.map(v => eq(customers.phone, v)))
    : eq(customers.phone, phoneVariants[0]);

  let customer = await db
    .select()
    .from(customers)
    .where(phoneCondition)
    .limit(1);

  if (customer.length === 0) {
    // Criar novo cliente
    await db.insert(customers).values({
      name: `Cliente ${customerPhone}`,
      phone: customerPhone,
      status: "active",
    });
    customer = await db
      .select()
      .from(customers)
      .where(phoneCondition)
      .limit(1);
  }

  if (customer.length === 0) {
    console.error("[MobileSync] Failed to create/find customer:", customerPhone);
    return;
  }

  const customerRecord = customer[0];

    // Buscar conversa aberta/assigned/recentemente fechada para este cliente
  // [FIX] Filtrar por instanceName se fornecido (multi-instância)
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const conversationConditions = [
    eq(conversations.customerId, customerRecord.id),
    eq(conversations.channel, "whatsapp"),
    or(
      eq(conversations.status, "open"),
      eq(conversations.status, "assigned"),
      and(
        eq(conversations.status, "closed"),
        gte(conversations.closedAt, thirtyDaysAgo)
      )
    )
  ];
  
  // Se temos instanceName, filtrar por ela para roteamento correto
  if (job.instanceName) {
    conversationConditions.push(eq(conversations.instanceName, job.instanceName));
  }
  
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(...conversationConditions))
    .orderBy(desc(conversations.lastMessageAt))
    .limit(1);

  let conversationId: number;

  if (job.fromMe) {
    // [FIX-ORDER] Mensagem outbound (fromMe = enviada pelo atendente): NÃO deve criar
    // conversa nova nem reordenar/incrementar unread. A mensagem outbound já foi registrada
    // pelo caminho direto (sendWhatsAppMessage); aqui só processamos o insert (com dedup).
    // A ordem das conversas deve ser preservada (lastMessageAt só é atualizado em inbound).
    conversationId = conv?.id ?? 0;
    if (!conversationId) {
      console.log("[MobileSync] fromMe sem conversa encontrada, ignorando job:", job.id);
      return;
    }
  } else if (!conv) {
    // Criar nova conversa (open, sem agente designado, sem queue)
    const insertResult = await db.insert(conversations).values({
      customerId: customerRecord.id,
      customerName: customerRecord.name,
      customerPhone: customerPhone,
      channel: "whatsapp",
      status: "open",
      assignedTo: null,
      queueId: null,
      openedAt: new Date(),
      lastMessageAt: new Date(),
      unreadCount: 1,
    });
    // Drizzle MySQL retorna [ResultSetHeader, fields] — insertId fica em [0]
    conversationId = (insertResult as any)?.[0]?.insertId ?? (insertResult as any)?.insertId;
    if (!conversationId) {
      console.error("[MobileSync] insertId undefined após insert de conversa!");
      return;
    }
    console.log("[MobileSync] Created new conversation:", conversationId, "for phone:", customerPhone);
  } else {
    conversationId = conv.id;
    const isReopening = conv.status === "closed" && !["venda", "orcamento", "engano"].includes(conv.closeReason || "");
    // Atualizar lastMessageAt, unreadCount e reabrir se fechada
    await db
      .update(conversations)
      .set({
        lastMessageAt: new Date(),
        unreadCount: isReopening ? 1 : sql<number>`unread_count + 1`,
        ...(isReopening ? {
          status: "open",
          assignedTo: null,
          queueId: null,
          closedAt: null,
          closeReason: null,
        } : {}),
      })
      .where(eq(conversations.id, conversationId));
  }

  // DUPLICATE CHECK: Verificar se já existe mensagem com mesmo externalId (o índice único é por provider+externalId)
  const existing = await db
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.externalId, job.messageId))
    .limit(1);

  if (existing.length > 0) {
    console.log("[MobileSync] Duplicate message ignored (by externalId):", job.messageId);
    return;
  }

  console.log("[MobileSync] Processing job:", job.id, "for conversation:", conversationId);

  // Ignorar reações (não são mensagens — são processadas separadamente pelo endpoint /api/messages/react)
  if (job.messageType === "reaction" || job.messageType === "reaction_message") {
    console.log("[MobileSync] Ignorando job de reação (não é mensagem):", job.id, "emoji:", job.messageText);
    return;
  }

  // Preparar conteúdo da mensagem
  let content = job.messageText || job.caption || "";
  if (!content && job.messageType) {
    const typeLabels: Record<string, string> = {
      image: "[Imagem]", audio: "[Áudio]", video: "[Vídeo]",
      document: "[Documento]", sticker: "[Sticker]", location: "[Localização]",
    };
    content = typeLabels[job.messageType] || "";
  }

  // Guarda: nao inserir mensagem de encerramento/pesquisa no chat
  const _normSync = String(content || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (_normSync.indexOf("aperfeic") >= 0 && _normSync.indexOf("atendimento") >= 0) {
    console.log("[MobileSync] Ignorando mensagem de encerramento/pesquisa:", content.substring(0, 40));
    return;
  }
  // Inserir mensagem na tabela conversation_messages
  let messageDbId: number;
  try {
    const insertResult = await db.insert(conversationMessages).values({
      conversationId,
      senderId: null, // Mensagem do agente, mas não há user_id no contexto do mobile-sync (será atualizado depois se necessário)
      senderType: "agent",
      content,
      fileUrl: job.mediaUrl || null,
      fileName: job.fileName || null,
      fileType: job.mimeType || null,
      fileSize: null,
      externalId: job.messageId,
      remoteJid: job.remoteJid,
      createdAt: new Date(job.messageTimestamp * 1000),
    });
    // MySQL: insertId está em insertResult[0].insertId
    messageDbId = (insertResult as any)?.[0]?.insertId ?? (insertResult as any)?.insertId ?? 0;
    if (!messageDbId) {
      console.error("[MobileSync] insertId undefined after message insert");
      return;
    }
  } catch (err: unknown) {
    const anyErr = err as any;
    const causeMsg = String(anyErr?.cause?.message || anyErr?.message || "");
    if (causeMsg.includes("Duplicate entry")) {
      // Race com o webhook/ingest ou outro job — mensagem já existe, ignorar
      console.log("[MobileSync] Duplicate entry on insert, ignoring:", job.messageId);
      return;
    }
    throw err;
  }

  // Se houver mídia com URL temporária do WhatsApp OU mediaKey/directPath (sem URL), baixar via Evolution API e subir para R2
  const hasMediaToDownload = job.messageId && (
    (job.mediaUrl && (
      job.mediaUrl.includes("mmg.whatsapp.net") || 
      job.mediaUrl.includes("pps.whatsapp.net") ||
      job.mediaUrl.includes("whatsapp.net") ||
      job.mediaUrl.includes("whatsapp.com")
    )) ||
    // Também baixar se não tem URL mas tem mediaKey/directPath (comum em mensagens fromMe)
    (!job.mediaUrl && (job.mediaKey || job.directPath))
  );
   
  if (hasMediaToDownload) {
    try {
      console.log("[MobileSync][S3] Triggering Evolution download for R2 upload, messageId:", job.messageId);
      const dbForUpload = await getDb();
      if (!dbForUpload) throw new Error("DB not available for S3 upload");

      const [configRecord] = await dbForUpload
        .select()
        .from(integrationSettings)
        .where(eq(integrationSettings.integrationType, "evolution_api"))
        .limit(1);

      if (configRecord?.config) {
        const configData =
          typeof configRecord.config === "string"
            ? JSON.parse(configRecord.config)
            : configRecord.config;

        const normalizedUrl = (configData.apiUrl as string).replace(/\/$/, "");
        // [FIX] Usar instanceName do job (rota correta) em vez da config padrão
        const instanceName = job.instanceName || configData.instanceName as string;
        
        // Usar downloadWhatsAppMediaFromEvolution que suporta mediaKey/directPath
        const { downloadWhatsAppMediaFromEvolution } = await import('../services/evolution-download.js');
        const { uploadToR2 } = await import('../r2-client.js');
        
        const mediaBuffer = await downloadWhatsAppMediaFromEvolution({
          url: job.mediaUrl || "",
          messageKey: { id: job.messageId, remoteJid: job.remoteJid, fromMe: true },
          mediaKey: job.mediaKey || undefined,
          directPath: job.directPath || undefined,
          instanceName,
        });
        
        if (mediaBuffer && mediaBuffer.length > 100) {
          const mime = job.mimeType || 'application/octet-stream';
          const ext = mime.split('/')[1] || 'bin';
          const fileName = job.fileName || `media-${Date.now()}.${ext}`;
          
          const r2Key = `evolution-api/${fileName}`;
          const uploadResult = await uploadToR2(mediaBuffer, r2Key, mime);
          
          if (uploadResult?.url) {
            console.log("[MobileSync][S3] ✅ Uploaded to R2:", uploadResult.url);
            
            await dbForUpload
              .update(conversationMessages)
              .set({ fileUrl: uploadResult.url, fileType: mime })
              .where(eq(conversationMessages.id, messageDbId));
            
            console.log("[MobileSync][S3] ✅ Message updated with R2 URL");
          }
        } else {
          console.log("[MobileSync][S3] ⚠️ Download returned empty buffer");
        }
      }
    } catch (error) {
      console.error("[MobileSync][S3] Error during R2 upload:", error);
      // Non-critical - message still saved with original URL
    }
  }

  // Notificar via SSE se houver agente designado
  const [updatedConv] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);

  if (updatedConv?.assignedTo) {
    const [insertedMessage] = await db
      .select()
      .from(conversationMessages)
      .where(
        and(
          eq(conversationMessages.conversationId, conversationId),
          eq(conversationMessages.externalId, job.messageId)
        )
      )
      .orderBy(sql`${conversationMessages.id} DESC`)
      .limit(1);

    if (insertedMessage && insertedMessage.id) {
      sseManager.emitToUser(String(updatedConv.assignedTo), {
        type: EVENTS.MESSAGE_NEW,
        data: {
          messageId: insertedMessage.id,
          conversationId,
          senderId: null,
          senderType: "agent",
          content,
          fileUrl: job.mediaUrl || null,
          fileType: job.messageType || null,
          createdAt: new Date(job.messageTimestamp * 1000).toISOString(),
        },
        timestamp: Date.now(),
      });
    }
  }
}

/**
 * Normaliza número do WhatsApp para formato interno
 */
function normalizeInboundNumber(remoteJid: string): string | null {
  // remoteJid é algo como "5511999999999@s.whatsapp.net" ou "+5511999999999@..."
  // Extrair apenas os dígitos
  const digits = remoteJid.replace(/\D/g, "");
  if (digits.length < 10) return null;

  // Garantir formato internacional (55 no início)
  let number = digits;
  if (!number.startsWith("55") && number.length === 11) {
    number = "55" + number;
  }

  return number;
}

/**
 * Inicializa o processador da fila (chamar no startup)
 */
export function startMobileSyncProcessor() {
  // Processar a cada 100ms se houver jobs
  const interval = setInterval(() => {
    if (queue.length > 0 && !isProcessing) {
      setImmediate(processQueue);
    }
  }, 100);

  // Limpar intervalo ao encerrar (opcional)
  return () => clearInterval(interval);
}
