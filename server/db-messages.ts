import { getDb } from "./db";
import {
  receivedMessages,
  customers,
  conversations,
  conversationMessages,
  agentStatus,
  agentPauses,
  queues,
  users,
  processedWebhookMessages,
  integrationSettings,
} from "../drizzle/schema";
import { eq, desc, and, or, sql, like, inArray, gte, lte } from "drizzle-orm";
import { sseManager, EVENTS } from "./_core/sse";
import { fetchEvolutionProfile } from "./messaging";
import { normalizeWhatsAppNumber, generatePhoneVariants, formatPhoneBR, findConversationByPhone } from "./utils/phone";

// Cache para evitar queries repetitivas de agent assignment
// __FIX_SSE_V4__ cache de atribuicao removido

async function pickLeastLoadedOnlineAgent(params: {
  provider: "whatsapp" | "instagram";
}) {
  // __FIX_SSE_V4__ cache por provider REMOVIDO: congelava o mesmo agente por 30s
  // em todas as conversas do canal, fazendo quem entrava depois nunca receber
  // mensagem em tempo real. A escolha agora e sempre por menor carga real.
  const db = await getDb();
  if (!db) return null;

  const connected = sseManager
    .getConnectedUsers()
    .map((id: any) => Number(id))
    .filter((id: number) => Number.isFinite(id) && id > 0);

  if (connected.length === 0) {
    console.log("[pickAgent] Nenhum atendente conectado via SSE — conversa fica SEM atribuicao");
    return null;
  }

  const rows = (await db.execute(sql`
    SELECT
      u.id AS userId,
      COUNT(c.id) AS loadCount,
      MAX(u.lastSignedIn) AS lastSignedIn
    FROM users u
    LEFT JOIN agent_pauses p
      ON p.agent_id = u.id AND p.status = 'active'
    LEFT JOIN conversations c
      ON c.assigned_to = u.id
     AND c.status IN ('open','assigned')
     AND c.channel = ${params.provider}
    WHERE u.role IN ('user', 'admin')
      AND u.id IN (${sql.join(connected.map((id: number) => sql`${id}`), sql`, `)})
      AND p.id IS NULL
    GROUP BY u.id
    ORDER BY loadCount ASC, u.id DESC
  `)) as any;

  const list: any[] = Array.isArray(rows) && Array.isArray(rows[0]) ? rows[0] : rows;
  if (!Array.isArray(list) || list.length === 0) return null;

  const minLoad = Number(list[0]?.loadCount ?? 0);
  const minRows = list.filter((r: any) => Number(r.loadCount ?? 0) === minLoad);
  const chosenId = Number(minRows[0]?.userId);
  if (!Number.isFinite(chosenId) || chosenId <= 0) return null;

  console.log("[pickAgent] escolhido userId=" + chosenId + " | carga=" + minLoad + " | candidatos=" + list.length);
  return { userId: chosenId, candidates: list.length, minLoad, source: "sse" };
}

/**
 * Get all received messages with optional filters
 */
export async function getReceivedMessages(filters?: {
  provider?: "whatsapp" | "instagram";
  processed?: boolean;
  customerId?: number;
  limit?: number;
}) {
  const db = await getDb();
  if (!db) return [];

  let query = db.select().from(receivedMessages);

  const conditions = [];
  if (filters?.provider) {
    conditions.push(eq(receivedMessages.provider, filters.provider));
  }
  if (filters?.processed !== undefined) {
    conditions.push(eq(receivedMessages.processed, filters.processed ? 1 : 0));
  }
  if (filters?.customerId) {
    conditions.push(eq(receivedMessages.customerId, filters.customerId));
  }

  if (conditions.length > 0) {
    query = query.where(and(...conditions)) as any;
  }

  query = query.orderBy(desc(receivedMessages.createdAt)) as any;

  if (filters?.limit) {
    query = query.limit(filters.limit) as any;
  }

  return await query;
}

/**
 * Get a single received message by ID
 */
export async function getReceivedMessageById(id: number) {
  const db = await getDb();
  if (!db) return null;

  const result = await db
    .select()
    .from(receivedMessages)
    .where(eq(receivedMessages.id, id))
    .limit(1);

  return result.length > 0 ? result[0] : null;
}

/**
 * Get a received message by external ID (from provider)
 */
export async function getReceivedMessageByExternalId(
  externalId: string,
  provider: "whatsapp" | "instagram"
) {
  const db = await getDb();
  if (!db) return null;

  const result = await db
    .select()
    .from(receivedMessages)
    .where(
      and(
        eq(receivedMessages.externalId, externalId),
        eq(receivedMessages.provider, provider)
      )
    )
    .limit(1);

  return result.length > 0 ? result[0] : null;
}

/**
 * Mark a message as processed
 */
export async function markMessageAsProcessed(
  id: number,
  updates?: {
    customerId?: number;
    ticketId?: number;
    automationFlowId?: number;
  }
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  await db
    .update(receivedMessages)
    .set({
      processed: 1,
      processedAt: new Date(),
      ...updates,
    })
    .where(eq(receivedMessages.id, id));

  return await getReceivedMessageById(id);
}

/**
 * Get conversation history for a phone number/user ID
 */
export async function getConversationHistory(
  fromNumber: string,
  provider: "whatsapp" | "instagram",
  limit: number = 50
) {
  const db = await getDb();
  if (!db) return [];

  return await db
    .select()
    .from(receivedMessages)
    .where(
      and(
        eq(receivedMessages.fromNumber, fromNumber),
        eq(receivedMessages.provider, provider)
      )
    )
    .orderBy(desc(receivedMessages.timestamp))
    .limit(limit);
}

// Função removida — usar generatePhoneVariants de utils/phone.ts

export async function findOrCreateCustomerByPhone(
  phone: string,
  name?: string,
  photoUrl?: string | null
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // 🚨 PONTO CRÍTICO: Normalização estrita com formatPhoneBR
  // Esta função garante que TODOS os números no banco tenham o mesmo formato
  const normalizedPhone = formatPhoneBR(phone);

  if (normalizedPhone.length < 10) {
    throw new Error(`Número muito curto após normalização: ${phone} → ${normalizedPhone}`);
  }

  // Busca por qualquer variação que possa existir no banco (com/sem 9, com +, etc.)
  // Usa TODAS as 6 variações possíveis para evitar duplicação
  const searchVariants = generatePhoneVariants(phone);

  let existing = await db
    .select({
      id: customers.id,
      name: customers.name,
      email: customers.email,
      phone: customers.phone,
      status: customers.status,
      photoUrl: customers.photoUrl,
    })
    .from(customers)
    .where(inArray(customers.phone, searchVariants))
    .limit(1);

  if (!existing || existing.length === 0) {
    const pushName = name;
    const finalName = (pushName && pushName.trim() !== '')
      ? pushName
      : `Cliente ${normalizedPhone.slice(-4)}`;

    const result = await db.insert(customers).values({
      name: finalName,
      phone: normalizedPhone, // Sempre salvo no formato normalizado
      photoUrl: photoUrl || null,
      status: "active",
    });

    const rawId = Array.isArray(result) ? result[0]?.insertId : result?.insertId || result?.lastInsertRowid;
    const newId = Number(rawId);

    if (!newId || isNaN(newId)) {
      throw new Error("Falha ao obter ID do cliente recém-criado");
    }

    existing = [{
      id: newId,
      name: finalName,
      email: null,
      phone: normalizedPhone,
      status: "active",
      photoUrl: photoUrl || null,
    } as any];

    // [AUTO-BROADCAST] Adicionar novo cliente a lista de broadcast padrao automaticamente
    try {
      const { broadcastLists, broadcastListMembers } = await import("../drizzle/schema");
      const { eq, and } = await import("drizzle-orm");
      
      let [defaultList] = await db.select().from(broadcastLists).where(eq(broadcastLists.name, "Todos os Contatos")).limit(1);
      if (!defaultList) {
        const insertResult = await db.insert(broadcastLists).values({
          name: "Todos os Contatos",
          description: "Lista automatica com todos os contatos que entraram em contato",
          createdAt: new Date(),
        });
        const listId = Array.isArray(insertResult) ? insertResult[0]?.insertId : insertResult?.insertId;
        if (listId) {
          defaultList = { id: Number(listId), name: "Todos os Contatos" } as any;
        }
      }
      
      if (defaultList?.id) {
        const [existingMember] = await db.select().from(broadcastListMembers).where(
          and(
            eq(broadcastListMembers.listId, defaultList.id),
            eq(broadcastListMembers.customerId, newId)
          )
        ).limit(1);
        
        if (!existingMember) {
          await db.insert(broadcastListMembers).values({
            listId: defaultList.id,
            customerId: newId,
            addedAt: new Date(),
          });
          console.log("[Auto-Broadcast] Cliente " + newId + " adicionado a lista Todos os Contatos");
        }
      }
    } catch (broadcastErr) {
      console.warn("[Auto-Broadcast] Erro ao adicionar cliente a lista:", broadcastErr);
    }
  }

  const customer = existing[0];

  // Se criamos agora ou encontramos existente, garantir que o nome/foto estejam atualizados
  if (name && customer.name !== name) {
    await db
      .update(customers)
      .set({ name, updatedAt: new Date() })
      .where(eq(customers.id, customer.id));
  }
  if (photoUrl && customer.photoUrl !== photoUrl) {
    await db
      .update(customers)
      .set({ photoUrl, updatedAt: new Date() })
      .where(eq(customers.id, customer.id));
  }

  return customer;
}

function buildInboundContent(message: {
  messageType: string;
  messageText?: string | null;
  caption?: string | null;
  text?: string | null;
  extendedTextMessage?: { text?: string } | null;
}) {
  if (message.text?.trim()) return message.text;
  
  // PROBLEMA 2: extendedTextMessage (respostas a status)
  if (message.extendedTextMessage?.text?.trim()) {
    return message.extendedTextMessage.text;
  }

  if (message.messageText?.trim()) return message.messageText;
  if (message.caption?.trim()) return message.caption;

  switch (message.messageType) {
    case "reaction":
      // Reações são salvas apenas como campo `reaction` na mensagem original,
      // mas se chegar aqui como mensagem isolada, mostra o emoji
      return message.messageText || "";
    case "image":
      return "[Imagem]";
    case "audio":
      return "[Audio]";
    case "video":
      return "[Video]";
    case "document":
      return "[Documento]";
    case "location":
      return "[Localizacao]";
    case "sticker":
    case "stickerMessage":
      return ""; // Sticker é renderizado como imagem no frontend
    case "extendedTextMessage":
      return "[Resposta a Status]";
    case "contact":
      return "[Contato]";
    default:
      return "[Mensagem]";
  }
}

// ==============================================
// Ingest inbound conversation message (WhatsApp/Instagram)
// ==============================================
export async function ingestInboundConversationMessage(message: {
  provider: "whatsapp" | "instagram";
  instanceName?: string | null; // [FIX] instancia Evolution que recebeu
  fromNumber: string;
  fromName?: string | null;
  messageType: string;
  messageText?: string | null;
  caption?: string | null;
  mediaUrl?: string | null;
  mediaId?: string | null;
  mimeType?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
  externalId?: string | null; // Evolution API message ID
  // Reply/Quoted fields
  replyToExternalId?: string | null;
  replyToContent?: string | null;
  createdAt?: Date;
}) {
  console.log("[Ingest] Starting for message from", message.fromNumber, "type:", message.messageType);
  
  const db = await getDb();
  if (!db) {
    console.error("[ingestInbound] Database not available!");
    return null;
  }


  // [fix70] Reação NUNCA cria cliente/conversa: processa e retorna antes do findOrCreate
  if (['reaction','reaction_message','reactionmessage'].includes(String((message as any).messageType || (message as any).type || '').toLowerCase())) {
    const _reEmoji = String((message as any).messageText || (message as any).reaction || (message as any).emoji || (message as any).reactionEmoji || '');
    const _reTarget = (message as any).reactionTargetExternalId || (message as any).replyToExternalId || (message as any).reactionTargetId || (message as any).reactionMessageId || null;
    try {
      if (_reTarget && _reEmoji) {
        const [_tgt] = await db.select({ id: conversationMessages.id }).from(conversationMessages).where(eq(conversationMessages.externalId, _reTarget)).limit(1);
        if (_tgt) { await db.update(conversationMessages).set({ reaction: _reEmoji }).where(eq(conversationMessages.id, _tgt.id)); console.log('[fix70] Reação aplicada na mensagem', _tgt.id, '=', _reEmoji); }
        else console.warn('[fix70] Alvo da reação não encontrado, ignorada (sem criar conversa):', _reTarget);
      } else {
        if (!_reTarget && !_reEmoji) console.warn('[fix70] Reação sem alvo/emoji, ignorada (sem criar conversa)');
      }
    } catch (e) { console.error('[fix70] Erro ao processar reação:', e); }
    return null;
  }  // 0. Deduplicação: verificar se mensagem já foi processada (com TTL de 24h)
  if (message.externalId) {
    const TTL_HOURS = 24;
    const cutoffTime = new Date(Date.now() - TTL_HOURS * 60 * 60 * 1000);
    
    const existing = await db
      .select()
      .from(processedWebhookMessages)
      .where(
        and(
          eq(processedWebhookMessages.id, message.externalId),
          sql`${processedWebhookMessages.processedAt} > ${cutoffTime.toISOString().slice(0, 19).replace('T', ' ')}`
        )
      )
      .limit(1);

    if (existing.length > 0) {
      console.log(`[Webhook] Duplicate message ignored (within TTL): ${message.externalId}`);
      return null;
    }

    // Marcar como processada
    await db.insert(processedWebhookMessages).values({ 
      id: message.externalId,
      provider: message.provider 
    });
    console.log(`[Webhook] New message registered: ${message.externalId}`);
  }

  // [fix-backfill] Descarta mensagens antigas vindas da sincronizacao de historico do WhatsApp
  // ANTES de criar cliente, para nao gerar clientes orfaos no banco
  const now = message.createdAt ?? new Date();
  const MAX_IDADE_MS = 24 * 60 * 60 * 1000; // 24 horas
  if (Date.now() - now.getTime() > MAX_IDADE_MS) {
    console.log("[fix-backfill] Ignorada mensagem antiga:", now.toISOString(), message.fromNumber);
    return null;
  }

  // 1. Find or create customer
  const customer = await findOrCreateCustomerByPhone(
    message.fromNumber,
    message.fromName || undefined
  );

  // 2. Fetch profile picture in background (non-blocking)
  // Download from WhatsApp CDN (proxied via Evolution API) and upload to R2.
  // Re-download if missing OR if the stored URL is a (now-expired) WhatsApp CDN link.
  const isExpiredCdn =
    !!customer?.photoUrl &&
    (customer.photoUrl.includes('whatsapp.net') ||
      customer.photoUrl.includes('whatsapp.com'));
  // [HEAD-GUARD] URL nao-CDN nao-vazia pode apontar p/ objeto apagado (845 mortas). Valida.
  let photoOk = false;
  if (message.provider === "whatsapp" && customer?.id && !!customer?.photoUrl && !isExpiredCdn) {
    try {
      const { isPhotoStillAlive } = await import('./services/profile-pic.js');
      photoOk = await isPhotoStillAlive(customer.photoUrl);
    } catch { photoOk = false; }
  }
  if (message.provider === "whatsapp" && customer?.id && (!customer?.photoUrl || isExpiredCdn || !photoOk)) {
    setImmediate(async () => {
      try {
        const { downloadAndUploadProfilePic } = await import('./services/profile-pic.js');
        await downloadAndUploadProfilePic(message.fromNumber, customer.id);
      } catch (err) {
        // Silently fail - photo is not critical
      }
    });
  }

  // 2b. CRITICAL: link received_messages to the customer so getConversations
  // LEFT JOIN (customers.id = receivedMessages.customerId) and the profile-pic
  // update resolve correctly. Without this, photos never show in the inbox.
  if (customer?.id) {
    await db
      .update(receivedMessages)
      .set({ customerId: customer.id })
      .where(
        and(
          eq(receivedMessages.fromNumber, message.fromNumber),
          eq(receivedMessages.provider, message.provider)
        )
      );
  }

  // 3. Pick least loaded online agent
  let picked = await pickLeastLoadedOnlineAgent({ provider: message.provider });
  const assignedUserId = picked && Number.isFinite(picked.userId) && picked.userId > 0
    ? picked.userId
    : null;

  console.log("[ingestInbound] 🎯 Agent pick result:", { picked: picked?.userId, assignedUserId, customerPhone: customer.phone });

  // 4. Get default queue
  const [defaultQueue] = await db
    .select()
    .from(queues)
    .where(eq(queues.status, "active"))
    .orderBy(desc(queues.priority))
    .limit(1);

  // 5. Find existing conversation by PHONE (últimos 8 dígitos)
  // Resolve problema de clientes duplicados com formatos diferentes de telefone
  const found = await findConversationByPhone(db, customer.phone, conversations, customers, message.instanceName);

  let conversationId = found?.conversationId;
  let existingConversation: unknown = null;

  if (conversationId) {
    [existingConversation] = await db
      .select({
        id: conversations.id,
        customerId: conversations.customerId,
        status: conversations.status,
        closeReason: conversations.closeReason,
        assignedTo: conversations.assignedTo,
        unreadCount: conversations.unreadCount,
      })
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);
    conversationId = existingConversation?.id;
  }
  // [fix-reopen] Cliente mandou mensagem nova: reabre a conversa fechada em vez de descartar
  if (existingConversation && existingConversation.status === "closed") {
    await db.update(conversations).set({ status: "open", closedAt: null, closeReason: null }).where(eq(conversations.id, existingConversation.id));
    console.log("[fix-reopen] Conversa", existingConversation.id, "reaberta por mensagem nova");
  } else if (!conversationId) {
    const [ultimaFechada] = await db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.customerId, customer.id), eq(conversations.status, "closed"))).orderBy(desc(conversations.lastMessageAt)).limit(1);
    if (ultimaFechada) {
      await db.update(conversations).set({ status: "open", closedAt: null, closeReason: null }).where(eq(conversations.id, ultimaFechada.id));
      conversationId = ultimaFechada.id;
      console.log("[fix-reopen] Conversa", ultimaFechada.id, "reaberta (ultima fechada)");
    }
  }


  // Se a conversa encontrada pertence a outro customerId, usar o correto
  if (existingConversation && existingConversation.customerId !== customer.id) {
    // Usar o customer da conversa existente (para manter consistência)
    console.log(`[ingestInbound] 🔄 Customer ID ajustado: ${customer.id} → ${existingConversation.customerId} (mesmo telefone)`);
  }

  // VERIFICAR DUPLICATA ANTES DE TUDO — se a mensagem já existe, não reabrir conversa
  if (message.externalId) {
    const duplicateMsgCheck = await db.select({ id: conversationMessages.id })
      .from(conversationMessages)
      .where(and(
        eq(conversationMessages.externalId, message.externalId),
        eq(conversationMessages.provider, message.provider || "whatsapp")
      ))
      .limit(1);
    if (duplicateMsgCheck.length > 0) {
      console.log(`[Ingest] Mensagem duplicata detectada antes do update: ${message.externalId}`);
      return null;
    }
  }

  // 6. Create or update conversation
  if (!conversationId) {
    // Create new conversation
    await db.insert(conversations).values({
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      channel: message.provider || "whatsapp", // fallback para whatsapp se undefined
      instanceName: message.instanceName || null, // [FIX] grava a instancia do numero chamado
      status: assignedUserId ? "assigned" : "open",
      assignedTo: assignedUserId,
      queueId: assignedUserId ? null : (defaultQueue?.id ?? null),
      openedAt: now,
      lastMessageAt: now,
      ...(message.instanceName ? { instanceName: message.instanceName } : {}), // [FIX] sem sobrescrever quando ausente
      unreadCount: 1,
    });

    const [newConversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.customerId, customer.id))
      .orderBy(desc(conversations.id))
      .limit(1);

    conversationId = newConversation?.id;
  } else {
    // Update existing conversation (ou reabrir conversa fechada apenas se closeReason válido)
    // Não reabrir se encerramento foi com motivo que envia mensagem de fechamento obrigatória
    // venda, orcamento e engano enviam mensagem de encerramento e NAO devem reabrir; apenas conversa_anterior (fechamento silencioso) pode reabrir.
    const closingReasonsWithMandatoryMessage: string[] = []; // [FIX] Pesquisa de satisfacao nao bloqueia mais o contato: nova mensagem do cliente sempre reabre a conversa fechada
    // Se conversa está fechada com motivo obrigatório de mensagem (ex: venda → pesquisa 1-5), NÃO reabrir.
    // Se closeReason é outro motivo ou nulo/vazio, pode reabrir.
    const hasMandatoryCloseMessage = !!existingConversation?.closeReason &&
      closingReasonsWithMandatoryMessage.includes(existingConversation.closeReason);
    const isReopening = existingConversation && existingConversation.status === "closed" && !hasMandatoryCloseMessage;
    const shouldAssign = !existingConversation?.assignedTo && assignedUserId;
    await db
      .update(conversations)
      .set({
        lastMessageAt: now,
        unreadCount: isReopening ? 1 : sql<number>`unread_count + 1`,
    ...(message.instanceName ? { instanceName: message.instanceName } : {}), // [FIX] atualiza instancia no reuso
        // Reabrir conversa fechada
        ...(isReopening
          ? {
              status: assignedUserId ? "assigned" : "open",
              assignedTo: assignedUserId ?? null,
              queueId: assignedUserId ? null : (defaultQueue?.id ?? null),
              closedAt: null,
              closeReason: null,
            }
          : {}),
        // Atribuir agente se não tinha
        ...(shouldAssign && !isReopening
          ? {
              assignedTo: assignedUserId,
              status: "assigned",
              queueId: null,
            }
          : {}),
      })
      .where(eq(conversations.id, conversationId));
  }

  // 7. ECONOMIA DE ESPAÇO: salvar apenas URL original (não baixar como base64)
  // O endpoint /api/media/:id fará fetch da Evolution API quando necessário
  let fileUrlToSave = message.mediaUrl || null;

  // 8. Insert conversation message — guard contra duplicata por externalId
  let duplicateCheck;
  if (message.externalId) {
    duplicateCheck = and(
      eq(conversationMessages.externalId, message.externalId),
      eq(conversationMessages.senderType, "customer")
    );
  } else {
    // Fallback: mensagens sem externalId (raro) — verificar por conteúdo + timestamp within 5s
    const timeWindowMs = 5000;
    const now = new Date();
    duplicateCheck = and(
      eq(conversationMessages.conversationId, conversationId),
      eq(conversationMessages.senderType, "customer"),
      eq(conversationMessages.content, message.messageText || message.caption || ""),
      gte(conversationMessages.createdAt, new Date(now.getTime() - timeWindowMs)),
      lte(conversationMessages.createdAt, new Date(now.getTime() + timeWindowMs))
    );
  }

  const [already] = await db
    .select({ id: conversationMessages.id })
    .from(conversationMessages)
    .where(duplicateCheck)
    .limit(1);
  if (already) {
    console.log(`[EvolutionDeduplication] Mensagem já processada, ignorando: ${message.externalId || 'sem externalId'}`);
    return null;
  }

  console.log(`[EvolutionDeduplication] Nova mensagem, processando: ${message.externalId || 'sem externalId'}`);

  // IDEMPOTENCY: skip if message with same externalId + provider already exists
  const externalIdToCheck = message.externalId ?? null;
  if (externalIdToCheck) {
    const existing = await db.select({ id: conversationMessages.id })
      .from(conversationMessages)
      .where(and(eq(conversationMessages.externalId, externalIdToCheck), eq(conversationMessages.provider, message.provider || "whatsapp")))
      .limit(1);
    if (existing.length > 0) {
      console.log(`[EvolutionDeduplication] ⏭️ Skipping duplicate message: ${externalIdToCheck}`);
      return null;
    }
  }
  
  // [fix69] Reacao NUNCA vira balao: aplica na mensagem original e sai sem inserir
  if (['reaction','reaction_message','reactionmessage'].includes(String((message as any).messageType || (message as any).type || '').toLowerCase())) {
    const emoji = (message as any).messageText || (message as any).reactionEmoji || null;
    const targetId = (message as any).reactionTargetExternalId || (message as any).replyToExternalId || (message as any).reactionTargetId || null;
    try {
      if (targetId && emoji) {
        const [tgt] = await db
          .select({ id: conversationMessages.id })
          .from(conversationMessages)
          .where(eq(conversationMessages.externalId, targetId))
          .limit(1);
        if (tgt) {
          await db.update(conversationMessages).set({ reaction: emoji }).where(eq(conversationMessages.id, tgt.id));
          console.log('[fix69] Reacao aplicada a mensagem', tgt.id, '=', emoji);
        } else {
          console.warn('[fix69] Alvo da reacao nao encontrado, ignorada (sem balao):', targetId);
        }
      } else {
        console.warn('[fix69] Reacao sem alvo/emoji, ignorada (sem balao)');
      }
    } catch (err) {
      console.error('[fix69] Erro ao processar reacao:', err);
    }
    return null;
  }
  console.log("[DB-INSERT] Inbound message - externalId:", message.externalId, "remoteJid:", (message as any).remoteJid, "provider:", message.provider, "replyToExternalId:", message.replyToExternalId);
  let insertResult: any;
  try {
  const insertResult = await db.insert(conversationMessages).values({
    conversationId,
    externalId: message.externalId ?? null,
    remoteJid: (message as any).remoteJid ?? null,
    provider: message.provider || "whatsapp",
    senderId: null,
    senderType: "customer",
    content: buildInboundContent(message),
    fileUrl: fileUrlToSave,
    fileName: message.fileName || null,
    fileType: message.mimeType || null,
    fileSize: message.fileSize || null,
    replyToExternalId: message.replyToExternalId ?? null,
    replyToContent: message.replyToContent ?? null,
    createdAt: now,
  });
    } catch (e: any) {
      // __FIX_SSE_V4__ corrida MobileSync x webhook: duplicidade nao pode estourar
      const errno = e?.errno ?? e?.cause?.errno ?? e?.code;
      const emsg = String(e?.message || "");
      if (errno === 1062 || emsg.includes("ER_DUP_ENTRY") || emsg.includes("Duplicate entry")) {
        const [_dup] = await db
          .select({ id: conversationMessages.id })
          .from(conversationMessages)
          .where(eq(conversationMessages.externalId, message.externalId ?? ""))
          .limit(1);
        console.log("[ingestOutbound] Duplicidade ignorada (ER_DUP_ENTRY):", message.externalId, "-> id", _dup?.id);
        return { conversationId, customerId: customer.id, messageDbId: _dup?.id };
      }
      throw e;
    }

  const rawMessageId = Array.isArray(insertResult) ? insertResult[0]?.insertId : insertResult?.insertId || insertResult?.lastInsertRowid;
  const messageDbId = Number(rawMessageId) || undefined;

  // 9. If it's a WhatsApp media message, trigger Evolution download to upload to R2
  // Covers: images, audio, video, documents with WhatsApp CDN URLs AND stickers/media with only mediaId (no URL)
  const needsR2Upload =
    message.provider === "whatsapp" &&
    message.externalId &&
    (
      // Case 1: any WhatsApp CDN URL (audio, image, video, document, profile pic, etc.)
      (fileUrlToSave?.includes("whatsapp.net") || fileUrlToSave?.includes("whatsapp.com")) ||
      // Case 2: has media but no URL (stickers, etc.) — mediaId or mimeType indicates media
      (!fileUrlToSave && (message.mediaId || ["sticker", "stickerMessage", "image", "audio", "video", "document"].includes(message.messageType || "")))
    );

  if (needsR2Upload) {
    try {
      console.log("[S3] Triggering Evolution download for R2 upload, messageId:", message.externalId);
      
      const [configRecord] = await db
        .select()
        .from(integrationSettings)
        .where(eq(integrationSettings.integrationType, "evolution_api"))
        .limit(1);
      
      if (configRecord?.config) {
        const configData = typeof configRecord.config === "string"
          ? JSON.parse(configRecord.config as string)
          : configRecord.config;
        const apiUrl = (configData.apiUrl as string)?.replace(/\/$/, "");
        const apiKey = (configData.apiKey as string) || (configData.accessToken as string);
        const instanceName = configData.instanceName as string;

        if (apiUrl && apiKey && instanceName) {
          const downloadUrl = `${apiUrl}/message/download/${instanceName}/${message.externalId}`;
          console.log("[S3] Calling Evolution download endpoint:", downloadUrl);
          
          const response = await fetch(downloadUrl, {
            headers: {
              "apikey": apiKey,
            },
            signal: AbortSignal.timeout(15000),
          });
          
          if (response.ok) {
            const data = await response.json();
            console.log("[S3] Download response:", data);
            
            const r2Url = data?.url || data?.mediaUrl || null;
            if (r2Url && r2Url.includes("r2.dev")) {
              console.log("[S3] ✅ Got R2 URL, updating message:", r2Url);
              
              await db
                .update(conversationMessages)
                .set({ fileUrl: r2Url })
                .where(eq(conversationMessages.id, messageDbId));
              
              console.log("[S3] Message updated with R2 URL");
            }
          } else {
            console.log("[S3] ❌ Download failed:", response.status, response.statusText);
          }
        }
      }
    } catch (error) {
      console.log("[S3] Error during R2 upload:", error);
      // Non-critical - message still saved with original URL
    }
  }

  console.log("[Ingest] ✅ Message ingested successfully:", {
    conversationId,
    messageDbId,
    content: buildInboundContent(message).substring(0, 50),
    assignedUserId
  });

  // 10. Notify connected agents via SSE (real-time update)
  const messageContent = message.messageText || message.caption || "[Mídia]";
  const sseMessage = {
  type: EVENTS.MESSAGE_NEW,
  data: {
  conversationId,
  assignedTo: assignedUserId,
  message: {
        id: messageDbId,
        content: buildInboundContent(message),
        senderType: "customer",
        fileUrl: fileUrlToSave,
        fileType: message.mimeType || null,
        createdAt: now.toISOString(),
      },
      customerName: customer.name,
      customerPhone: customer.phone,
      customerAvatar: customer.photoUrl,
    },
    timestamp: Date.now(),
  };

  const sseConvUpdate = {
    type: !existingConversation ? EVENTS.CONVERSATION_NEW : EVENTS.CONVERSATION_UPDATE,
    data: {
      id: conversationId,
      conversationId,
      lastMessageAt: now.toISOString(),
      lastMessage: messageContent,
      unreadCount: existingConversation ? (existingConversation.unreadCount + 1) : 1,
      status: assignedUserId ? "assigned" : "open",
      assignedTo: assignedUserId,
      customerName: customer.name,
      customerPhone: customer.phone,
      customerAvatar: customer.photoUrl,
    },
    timestamp: Date.now(),
  };

  // BROADCAST STRATEGY: 
  // 1. Notify the assigned agent specifically
  // 2. Notify ALL connected users if it's a NEW conversation or UNASSIGNED
  if (assignedUserId) {
    sseManager.emitToUser(String(assignedUserId), sseMessage);
    sseManager.emitToUser(String(assignedUserId), sseConvUpdate);
    
    // Also notify ALL because admins need to see the update in the list
    sseManager.emitToAll(sseConvUpdate);
  } else {
    // __FIX_SSE_V4__ fallback: sem agente atribuido, broadcast para todos
    console.log("[ingestInbound] Sem agente atribuido — broadcast para todos:", sseManager.getConnectedUsers().join(", ") || "(nenhum)");
    sseManager.emitToAll(sseMessage);
    sseManager.emitToAll(sseConvUpdate);
  }

  return { conversationId, customerId: customer.id };
}


export async function listReceivedMessages(filters?: {
  provider?: string;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];
  if (filters?.provider) {
    conditions.push(eq(receivedMessages.provider, filters.provider));
  }

  let query = db.select().from(receivedMessages);
  if (conditions.length > 0) {
    query = query.where(and(...conditions)) as any;
  }

  const messages = await query;

  const stats = {
    total: messages.length,
    processed: messages.filter(m => m.processed === 1).length,
    pending: messages.filter(m => m.processed === 0).length,
    byType: {} as Record<string, number>,
    byProvider: {} as Record<string, number>,
  };

  messages.forEach(msg => {
    stats.byType[msg.messageType] = (stats.byType[msg.messageType] || 0) + 1;
    stats.byProvider[msg.provider] = (stats.byProvider[msg.provider] || 0) + 1;
  });

  return stats;

  // 11. Trigger automation flows (WhatsApp/Business) - fire and forget
  setImmediate(async () => {
    try {
      const { findAndExecuteFlowForTrigger } = await import("./flow-engine");
      await findAndExecuteFlowForTrigger(message.fromNumber, customer, conversationId);
    } catch (err) {
      console.error("[Flow Engine] Error:", err);
    }
  });

  return { conversationId, customerId: customer.id };
}
// ==============================================
// Ingest outbound conversation message (WhatsApp/Instagram)
// ==============================================
export async function ingestOutboundConversationMessage(message: {
  provider: "whatsapp" | "instagram";
  toNumber: string;
  fromUserId: number; // ID do agente que enviou
  fromUserName?: string | null; // Nome do agente
  fromUserPosition?: string | null; // Cargo do agente
  messageType: string;
  messageText?: string | null;
  caption?: string | null;
  mediaUrl?: string | null;
  mediaId?: string | null;
  mimeType?: string | null;
  fileName?: string | null;
  fileSize?: number | null;
  externalId?: string | null; // Evolution API message ID
  replyToExternalId?: string | null; // ✅ ID da mensagem respondida (reply)
  instanceName?: string | null; // Instância Evolution que enviou (para rotear a conversa correta)
  createdAt?: Date;
}) {
  console.log("[ingestOutbound] Starting for message to", message.toNumber, "type:", message.messageType);
  
  const db = await getDb();
  if (!db) {
    console.error("[ingestOutbound] Database not available!");
    return null;
  }

  // [fix48] Idempotência: não duplicar outbound já persistido (MobileSync + webhook disputam o mesmo externalId)
  if (message.externalId) {
    try {
      const existingOut = await db.query.conversationMessages.findFirst({
        where: (cm, { eq }) => eq(cm.externalId, message.externalId as string),
      });
      if (existingOut) {
        console.log("[ingestOutbound] ✅ Duplicado ignorado (externalId já existe):", message.externalId);
        return existingOut;
      }
    } catch (dupErr) {
      console.error("[ingestOutbound] check dup falhou (segue):", (dupErr as Error).message);
    }
  }

  // 1. Find customer by phone number
  const customer = await findOrCreateCustomerByPhone(
    message.toNumber,
    undefined,
    null
  );

  if (!customer) {
    console.error("[ingestOutbound] Customer not found for:", message.toNumber);
    return null;
  }

  // 2. Find existing conversation or create new one
  // [FIX-ROUTE] Passa a instancia que enviou para reaproveitar a conversa certa
  let found = await findConversationByPhone(db, customer.phone, conversations, customers, message.instanceName);
  
  // Try phone variants if not found (Brazilian number normalization)
  if (!found) {
    const variants = generatePhoneVariants(customer.phone);
    for (const variant of variants) {

      found = await findConversationByPhone(db, variant, conversations, customers, message.instanceName);
      if (found) {
        console.log("[ingestOutbound] ✅ Found conversation with variant:", variant);
        break;
      }
    }
  }
  
  let conversationId: number;
  // Create conversation if not found
  if (!found) {
    console.log("[ingestOutbound] ⚠️ No conversation found for", customer.phone, "→ creating new one");
    const [newConv] = await db.insert(conversations).values({
      customerId: customer.id,
      customerName: customer.name || null,
      customerPhone: customer.phone,
      channel: message.provider || "whatsapp",
      status: "open",
      assignedTo: message.fromUserId || null,
      instanceName: message.instanceName || null, // [FIX] Salvar instanceName na conversa
    }).returning();
    found = { conversationId: newConv.id };
  }
  
  if (found?.conversationId) {
    conversationId = found.conversationId;
  } else {
    // Create new conversation
    const [newConv] = await db.insert(conversations).values({
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone,
      channel: message.provider,
      status: "open",
      assignedTo: message.fromUserId,
      openedAt: message.createdAt || new Date(),
      lastMessageAt: message.createdAt || new Date(),
      unreadCount: 0,
      instanceName: message.instanceName || null, // [FIX] Salvar instanceName na conversa
    });
    conversationId = newConv.id;
  }

  // 3. Insert message into conversation_messages
  // IDEMPOTENCY: skip if outbound message with same externalId already exists
  const outboundExtId = message.key?.id || message.messageId || null;
  if (outboundExtId) {
    const existingOut = await db.select({ id: conversationMessages.id })
      .from(conversationMessages)
      .where(and(eq(conversationMessages.externalId, outboundExtId), eq(conversationMessages.provider, "whatsapp")))
      .limit(1);
    if (existingOut.length > 0) {
      console.log("[ingestOutbound] ⏭️ Skipping duplicate outbound message:", outboundExtId);
      return null;
    }
  }
// [diag-media] o que o webhook entrega no outbound
  console.log("[diag-media] OUTBOUND:", JSON.stringify({
    messageType: message.messageType,
    mediaUrl: message.mediaUrl ? String(message.mediaUrl).substring(0,90) : null,
    mimeType: message.mimeType || null,
    fileName: message.fileName || null,
    externalId: message.externalId || message.key?.id || null,
  }));
    // FIX: Reconstruir URL completa do R2 se o webhook limpou para caminho relativo
    let fileUrlToSave = message.mediaUrl || null;
    if (fileUrlToSave && !fileUrlToSave.startsWith("http") && !fileUrlToSave.startsWith("evolution-api")) {
      const r2Base = process.env.R2_PUBLIC_URL || "https://pub-33c481f0a9e94adb8870472308f49471.r2.dev";
      const key = fileUrlToSave.startsWith("media/") ? fileUrlToSave : "media/" + fileUrlToSave;
      fileUrlToSave = r2Base + "/" + key;
      console.log("[ingestOutbound] Reconstructed full R2 URL:", fileUrlToSave);
    }
    
    let insertResult: any;
    try {
    insertResult = await db.insert(conversationMessages).values({
    conversationId,
    externalId: message.externalId || null,
    replyToExternalId: message.replyToExternalId || null, // ✅ Salvar referência do reply
    replyToContent: message.replyToContent || null, // ✅ Salvar conteúdo da mensagem respondida
    senderId: message.fromUserId,
    senderName: message.fromUserName || null,
    senderPosition: message.fromUserPosition || null,
    senderType: "agent",
    content: message.messageText || message.caption || buildInboundContent({
      messageType: message.messageType,
      messageText: message.messageText,
      caption: message.caption,
    } as any),
    fileUrl: fileUrlToSave || null,
    fileName: message.fileName || null,
    fileType: message.mimeType || null,
    fileSize: message.fileSize || null,
    createdAt: message.createdAt || new Date(),
  });
    } catch (_insErr: any) {
      const _code = String(_insErr?.cause?.code || _insErr?.code || "");
      const _constraint = String(_insErr?.cause?.constraint || _insErr?.constraint || "");
      const _detail = String(_insErr?.cause?.detail || _insErr?.detail || "");
      const _msg = String(_insErr?.cause?.message || _insErr?.message || "");
      if (_code === "23505" || _code === "ER_DUP_ENTRY" || /duplicate key|duplicate entry/i.test(_msg + " " + _detail)) {
        console.log("[ingestOutbound] duplicata ignorada (constraint):", message.externalId || message.key?.id);
        return { conversationId, customerId: customer.id, messageDbId: undefined as any };
      }
      console.error("[ingestOutbound] FALHA NO INSERT", JSON.stringify({
        code: _code, constraint: _constraint, detail: _detail.slice(0, 300), msg: _msg.slice(0, 200),
        externalId: message.externalId || null, messageType: message.messageType || null,
        fileUrl: fileUrlToSave ? String(fileUrlToSave).slice(0, 90) : null,
        fileName: message.fileName || null, fileType: message.mimeType || null,
        fileSize: message.fileSize || null,
        contentLen: String(message.messageText || message.caption || "").length,
        replyToExternalId: message.replyToExternalId || null,
        replyToMessageId: message.replyToMessageId || null,
      }));
      throw _insErr;
    }

  const rawMessageId = Array.isArray(insertResult) ? insertResult[0]?.insertId : insertResult?.insertId || insertResult?.lastInsertRowid;
  const messageDbId = Number(rawMessageId) || undefined;

  console.log("[ingestOutbound] ✅ Message ingested successfully:", {
    conversationId,
    messageDbId,
    content: (message.messageText || message.caption || "[Mídia]").substring(0, 50),
  });

  return { conversationId, customerId: customer.id, messageDbId };
}
