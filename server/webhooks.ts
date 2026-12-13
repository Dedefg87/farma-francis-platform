import { Router, Request, Response } from "express";
import { getDb } from "./db";

// ============================================
// 🛡️ GLOBAL ERROR HANDLERS - capturar crashes que escapam do try/catch
// ============================================
process.on('unhandledRejection', (reason) => {
  console.error('🔴 [UNHANDLED REJECTION]', reason?.message || reason);
});
process.on('uncaughtException', (err) => {
  console.error('🔴 [UNCAUGHT EXCEPTION]', err?.message, err?.stack);
});
import {
  apiConfigurations,
  receivedMessages,
  integrationSettings,
  conversations,
  conversationMessages,
  customers,
  broadcastListMembers,
  broadcastLists,
  storyCache,
} from "../drizzle/schema";
import { eq, and, desc, sql } from "drizzle-orm";
import {
  getReceivedMessageByExternalId,
  ingestInboundConversationMessage,
  ingestOutboundConversationMessage,
  findOrCreateCustomerByPhone,
} from "./db-messages";

import { enqueueMobileSyncJob } from "./queue/mobile-sync";
import crypto from "crypto";
import { sseManager, EVENTS } from "./_core/sse";
import { formatPhoneBR } from "./utils/phone";
import { guardHistorico } from './historico.guard';

// Import debug module
let debugModule: unknown = null;
try {
  debugModule = require("./debug");
} catch (e) {
  console.error("[Webhooks] Debug module not loaded");
}

// In-memory cache of customer profile pictures to avoid hitting provider APIs on every message.
// key: `${provider}:${fromNumber}` -> { url, fetchedAt }
// CRITICAL: We ONLY cache URLs that are actually reachable (R2 or data URLs).
// Raw WhatsApp CDN URLs (pps.whatsapp.net, mmg.whatsapp.net) are expired the moment
// they leave the WhatsApp session, so we NEVER cache them — otherwise the UI loads
// a broken <img> and the avatar appears empty.
const profilePicCache = new Map<string, { url: string | null; fetchedAt: number }>();
const PROFILE_PIC_TTL_MS = 6 * 60 * 60 * 1000; // 6h

/**
 * Returns true only if the URL is a permanently reachable media URL
 * (R2 public bucket, our own proxy, or data: inline). WhatsApp CDN URLs
 * are rejected here because they are session-bound and expire immediately
 * for any non-WhatsApp client.
 */
function isReachableMediaUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  if (url.startsWith('data:')) return true;
  // Our R2 public bucket
  if (url.includes('.r2.dev') || url.includes('r2.cloudflarestorage.com')) return true;
  // Our own origin
  if (url.startsWith('/') || url.includes('farmafrancis')) return true;
  // WhatsApp CDN URLs are EXPIRED — they only work from within WhatsApp
  if (url.includes('whatsapp.net') || url.includes('whatsapp.com')) return false;
  // Anything else http — assume reachable (external CDN/CDN with public access)
  if (url.startsWith('http')) return true;
  return false;
}

async function resolveProfilePic(
  provider: "whatsapp" | "instagram",
  fromNumber: string
): Promise<string | null> {
  const key = `${provider}:${fromNumber}`;
  const cached = profilePicCache.get(key);
  if (cached && Date.now() - cached.fetchedAt < PROFILE_PIC_TTL_MS) {
    return cached.url;
  }
  let url: string | null = null;
  try {
    if (provider === "whatsapp") {
      const { fetchEvolutionProfile } = await import("./messaging");
      const prof = await fetchEvolutionProfile(fromNumber);
      const raw = prof?.profilePicture || null;
      // Only accept if it's a permanently reachable URL (R2/data:).
      // WhatsApp CDN profile pics expire the moment they leave the WhatsApp
      // session, so we reject them here to avoid storing broken URLs.
      url = isReachableMediaUrl(raw) ? raw : null;
    } else {
      const { fetchInstagramProfile } = await import("./messaging");
      const prof = await fetchInstagramProfile(fromNumber);
      const raw = prof?.profilePicture || null;
      url = isReachableMediaUrl(raw) ? raw : null;
    }
  } catch (e) {
    console.warn(`[ProfilePic] Failed to fetch for ${key}:`, (e as Error).message);
  }
  profilePicCache.set(key, { url, fetchedAt: Date.now() });
  return url;
}


const router = Router();
const isProduction = process.env.NODE_ENV === "production";

const addDebugLog =
  debugModule?.addLog ||
  ((level: string, category: string, message: string, data?: unknown) => {
    console.log(`[${level.toUpperCase()}] [${category}]`, message, data);
  });

const addDebugLogWebhook =
  debugModule?.webhookLogger ||
  ((req: unknown, res: unknown, next: unknown) => {
    console.log(`[WEBHOOK] ${req.method} ${req.url}`);
    next();
  });

/**
 * Normalizar número de telefone brasileiro
 * Remove o 9 do celular se presente (padroniza para DDD + número fixo)
 * Garante que número brasileiro tenha formato correto
 */
function normalizeBrazilianNumber(value: string): string {
  // Remove todos os caracteres não numéricos
  const cleaned = value.replace(/\D/g, "");

  // Se não começar com 55 (Brasil), adiciona
  let normalized = cleaned;
  if (!normalized.startsWith("55")) {
    if (normalized.startsWith("9")) {
      // Número começa com 9, adiciona 55 na frente
      normalized = "55" + normalized;
    }
    // Se não começar com 9 nem 55, adiciona 55
    if (!normalized.startsWith("55") && normalized.length > 0) {
      normalized = "55" + normalized;
    }
  }

  // Agora normaliza para formato brasileiro sem 9
  // Se tem 13 dígitos (55 + DDD + 9 + número), remove o 9
  if (normalized.length === 13 && normalized.startsWith("55")) {
    normalized = normalized.substring(0, 2) + normalized.substring(3);
  }

  return normalized;
}

/**
 * Limpa URL do R2 para obter apenas o caminho relativo dentro do bucket.
 * Remove query string, nome do bucket e deixa o path (ex: evolution-api/.../file.jpg)
 */
// Fetch full message from Evolution API by message ID
async function fetchMessageFromEvolution(messageId: string): Promise<any> {
  try {
    const EVO_URL = process.env.EVOLUTION_API_URL || "https://evolution-api-production-ffea.up.railway.app";
    const EVO_KEY = process.env.EVOLUTION_API_KEY || "7296ECE8D5DB-401B-8C39-2147777EA59B";
    const EVO_INSTANCE = process.env.EVOLUTION_INSTANCE_NAME || "Meu";
    const response = await fetch(`${EVO_URL}/chat/findMessages/${EVO_INSTANCE}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "apikey": EVO_KEY },
      body: JSON.stringify({ where: { key: { id: messageId } }, limit: 1 }),
    });
    if (!response.ok) {
      console.log("[Evolution Webhook] fetchMessageFromEvolution failed:", response.status);
      return null;
    }
    const data = await response.json();
    const records = data?.messages?.records || data?.records || [];
    if (records.length === 0) {
      console.log("[Evolution Webhook] fetchMessageFromEvolution: no records found for", messageId);
      return null;
    }
    console.log("[Evolution Webhook] fetchMessageFromEvolution: found message, type:", records[0].messageType);
    return records[0];
  } catch (err) {
    console.error("[Evolution Webhook] fetchMessageFromEvolution error:", err);
    return null;
  }
}

function cleanR2Url(url: string | null | undefined): string | null {
  console.log("[cleanR2Url] Input URL:", url?.substring(0, 120));
  if (!url) return null;

  // Verificar se é URL do R2 (r2.cloudflarestorage.com ou .r2.dev)
  const isR2 =
    url.includes(".r2.") ||
    url.includes("r2.cloudflarestorage.com") ||
    url.includes(".r2.dev");

  if (!isR2) {
    // Não é URL do R2, ignorar (não salvar)
    console.log("[Webhooks] Non-R2 URL, skipping:", url.substring(0, 80));
    return null;
  }

  try {
    const parsed = new URL(url);
    // pathname exemplo: /bucket-name/evolution-api/xxxx/file.jpg
    const pathname = parsed.pathname;
    // Separar partes e remover o primeiro segmento (bucket name)
    const parts = pathname.split("/").filter(Boolean);
    if (parts.length < 2) {
      console.log("[Webhooks] R2 URL has no bucket+path:", url);
      return null;
    }
    const relativePath = parsed.hostname.endsWith(".r2.dev") ? parts.join("/") : parts.slice(1).join("/");
    console.log("[Webhooks] Cleaned R2 path:", relativePath);
    return relativePath;
  } catch (e) {
    console.error("[Webhooks] Failed to parse R2 URL:", url, e);
    return null;
  }
}

/**
 * Get Evolution API configuration
 */
async function getEvolutionConfig() {
  const db = await getDb();
  if (!db) return null;

  const [config] = await db
    .select()
    .from(integrationSettings)
    .where(eq(integrationSettings.integrationType, "evolution_api"))
    .limit(1);

  if (!config || !config.isActive) return null;

  const configData =
    typeof config.config === "string"
      ? JSON.parse(config.config)
      : config.config;

  const apiUrl = configData.apiUrl as string | undefined;
  const apiKey = configData.apiKey || configData.accessToken;
  const instanceName = configData.instanceName;

  if (!apiUrl || !apiKey || !instanceName) return null;

  return {
    apiUrl: apiUrl.replace(/\/$/, ""),
    apiKey,
    instanceName,
  };
}
/**
 * Evolution API payloads vary a lot. Try to extract the contact JID/phone
 * from multiple possible shapes.
 */
function extractEvolutionRemoteJid(body: unknown): string | null {
  if (!body) return null;

  const data = body?.data || body?.payload || body;
  const msg0 =
    data?.messages?.[0] ||
    data?.message ||
    body?.message ||
    body?.messages?.[0] ||
    body?.data?.messages?.[0];

  const key =
    data?.key ||
    data?.data?.key ||
    data?.message?.key ||
    msg0?.key ||
    msg0?.message?.key;

  const sender = data?.sender || body?.sender;
  const destination = data?.destination || body?.destination;

  const senderStr = typeof sender === "string" ? sender : null;
  const destinationStr = typeof destination === "string" ? destination : null;

  const candidates = [
    body?.remoteJid,
    body?.data?.remoteJid,
    data?.remoteJid,
    key?.remoteJid,
    msg0?.key?.remoteJid,
    msg0?.remoteJid,
    data?.from,
    data?.chatId,
    senderStr,
    sender?.remoteJid,
    sender?.jid,
    sender?.id,
    sender?.phone,
    sender?.number,
    destinationStr,
    destination?.remoteJid,
    destination?.jid,
    destination?.id,
    destination?.phone,
    destination?.number,
  ].filter(Boolean);

  for (const c of candidates) {
    if (typeof c !== "string") continue;
    // Ignore destination URLs that are not JIDs
    if (c.startsWith("http://") || c.startsWith("https://")) continue;
    return c;
  }

  return null;
}

/**
 * Normalizar número para busca no banco (sem +)
 * DEPRECATED: Use formatPhoneBR em vez disso
 */
function normalizeForDb(value: string): string {
  return value.replace(/\D/g, "");
}

/**
 * Normalizar número de entrada do webhook (com +)
 * Usa formatPhoneBR internamente e adiciona + se necessário para consistência
 */
function normalizeInboundNumber(value: string | undefined | null) {
  if (!value) return null;
  // Remove sufixo WhatsApp (@s.whatsapp.net) se houver
  const stripped = value.split("@")[0];
  if (!stripped) return null;

  // Usar a função de normalização estrita
  const normalized = formatPhoneBR(stripped);
  return normalized; // return without +, as formatPhoneBR does
}

/**
 * Verificar se dois números brasileiros são o mesmo contato
 * Considera números com ou sem 9 como o mesmo contato
 */
function isSameBrazilianNumber(num1: string, num2: string): boolean {
  const n1 = normalizeBrazilianNumber(num1);
  const n2 = normalizeBrazilianNumber(num2);
  return n1 === n2;
}

function logWebhookSummary(
  provider: "WhatsApp" | "Instagram",
  payload: unknown
) {
  if (!isProduction) {
    console.log(
      `[${provider} Webhook] Received payload:`,
      JSON.stringify(payload, null, 2)
    );
    return;
  }
  const body = payload as { entry?: unknown[] };
  const entryCount = Array.isArray(body?.entry) ? body.entry.length : 0;
  console.log(
    `[${provider} Webhook] Received payload with ${entryCount} entries`
  );
}

/**
 * WhatsApp Webhook Verification (GET)
 * Called by Meta when setting up the webhook
 */
router.get("/whatsapp", async (req: Request, res: Response) => {
  try {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    console.log("[WhatsApp Webhook] Verification request:", {
      mode,
      token: token ? "***" : undefined,
    });

    if (mode === "subscribe") {
      // Get stored verify token from database
      const db = await getDb();
      if (!db) {
        return res.status(500).send("Database not available");
      }

      // Buscar configuração da tabela integration_settings
      const config = await db
        .select()
        .from(integrationSettings)
        .where(eq(integrationSettings.integrationType, "whatsapp_business"))
        .limit(1);

      if (config.length === 0) {
        console.log("[WhatsApp Webhook] No configuration found");
        return res.status(403).send("No configuration found");
      }

      // Parse config JSON
      const configData =
        typeof config[0].config === "string"
          ? JSON.parse(config[0].config)
          : config[0].config;
      const storedToken = configData.webhookVerifyToken;

      console.log("[WhatsApp Webhook] Verify token present:", Boolean(token));
      console.log(
        "[WhatsApp Webhook] Stored token present:",
        Boolean(storedToken)
      );

      if (token === storedToken) {
        console.log("[WhatsApp Webhook] Verification successful");
        return res.status(200).send(challenge);
      } else {
        console.log("[WhatsApp Webhook] Token mismatch");
        return res.status(403).send("Verification token mismatch");
      }
    }

    res.status(400).send("Invalid verification request");
  } catch (error) {
    console.error("[WhatsApp Webhook] Verification error:", error);
    res.status(500).send("Internal server error");
  }
});

/**
 * WhatsApp Webhook Message Handler (POST)
 * Receives incoming messages from WhatsApp Business API (Meta Official)
 * Supports: messages, statuses, contacts
 */
router.post("/whatsapp", async (req: Request, res: Response) => {
  try {
    const body = req.body;

    logWebhookSummary("WhatsApp", body);

    // Validate signature if app secret is configured
    const signature = req.headers["x-hub-signature-256"] as string | undefined;
    if (!signature && isProduction) {
      console.error("[WhatsApp Webhook] Missing signature in production");
      return res.status(403).send("Missing signature");
    }
    if (signature) {
      const isValid = await validateWhatsAppSignature(
        (req as any).rawBody,
        signature
      );
      if (!isValid) {
        console.error("[WhatsApp Webhook] Invalid signature");
        return res.status(403).send("Invalid signature");
      }
      console.log("[WhatsApp Webhook] Signature validated successfully");
    }

    // Acknowledge receipt immediately (Meta requires 200 OK within 20s)
    res.status(200).send("EVENT_RECEIVED");

    // Process asynchronously to not block webhook response
    setImmediate(() => {
      processMetaWhatsAppWebhook(body).catch((err) => {
        console.error("[Meta WhatsApp Webhook] Background processing error:", err);
      });
    });
  } catch (error) {
    console.error("[WhatsApp Webhook] Handler error:", error);
    res.status(500).send("Internal server error");
  }
});

/**
 * Instagram Webhook Verification (GET)
 * Called by Meta when setting up the webhook
 */
router.get("/instagram", async (req: Request, res: Response) => {
  try {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    console.log("[Instagram Webhook] Verification request:", {
      mode,
      token: token ? "***" : undefined,
    });

    if (mode === "subscribe") {
      // Get stored verify token from database
      const db = await getDb();
      if (!db) {
        return res.status(500).send("Database not available");
      }

      // Buscar configuração da tabela integration_settings
      const config = await db
        .select()
        .from(integrationSettings)
        .where(eq(integrationSettings.integrationType, "instagram_graph"))
        .limit(1);

      if (config.length === 0) {
        console.log("[Instagram Webhook] No configuration found");
        return res.status(403).send("No configuration found");
      }

      // Parse config JSON
      const configData =
        typeof config[0].config === "string"
          ? JSON.parse(config[0].config)
          : config[0].config;
      const storedToken = configData.webhookVerifyToken;

      if (token === storedToken) {
        console.log("[Instagram Webhook] Verification successful");
        return res.status(200).send(challenge);
      } else {
        console.log("[Instagram Webhook] Token mismatch");
        return res.status(403).send("Verification token mismatch");
      }
    }

    res.status(400).send("Invalid verification request");
  } catch (error) {
    console.error("[Instagram Webhook] Verification error:", error);
    res.status(500).send("Internal server error");
  }
});

/**
 * Instagram Webhook Message Handler (POST)
 * Receives incoming messages from Instagram Graph API
 */
router.post("/instagram", async (req: Request, res: Response) => {
  try {

    logWebhookSummary("Instagram", body);

    // Validate signature if app secret is configured
    const signature = req.headers["x-hub-signature-256"] as string | undefined;
    if (!signature && isProduction) {
      console.error("[Instagram Webhook] Missing signature in production");
      return res.status(403).send("Missing signature");
    }
    if (signature) {
      const isValid = await validateInstagramSignature(
        (req as any).rawBody,
        signature
      );
      if (!isValid) {
        console.error("[Instagram Webhook] Invalid signature");
        return res.status(403).send("Invalid signature");
      }
      console.log("[Instagram Webhook] Signature validated successfully");
    }

    // Acknowledge receipt immediately
    res.status(200).send("EVENT_RECEIVED");

    // Process the webhook asynchronously
    processInstagramWebhook(body).catch(error => {
      console.error("[Instagram Webhook] Processing error:", error);
    });
  } catch (error) {
    console.error("[Instagram Webhook] Handler error:", error);
    res.status(500).send("Internal server error");
  }
});

/**
 * Evolution API Webhook (POST)
 * Supports both /evolution and /evolution/:event (when webhook_by_events is true)
 */
router.post("/evolution", async (req: Request, res: Response) => {
  return handleEvolutionWebhook(req, res);
});

// __FIX_EVO_ROUTE__ [fix] Evolution com webhookByEvents=true envia /evolution/<evento>.
// Sem esta rota o Express devolvia 404 e o CRM nunca processava as mensagens.
// Funciona com webhookByEvents true E false.
router.post("/evolution/:event", async (req: Request, res: Response) => {
  const evt = String(req.params.event || "").replace(/^\/+/, "");
  console.log("🔵 [Evolution Route] /evolution/" + evt + " apikey:", String(req.query.apikey || "").substring(0, 20));
  if (evt && !req.body?.event && !req.body?.data?.event) {
    // injeta o nome do evento para o handler detectar corretamente
    req.body = { ...(req.body || {}), event: evt.replace(/_/g, ".") };
  }
  return handleEvolutionWebhook(req, res);
});

// Keep the original WhatsApp verification route (was incorrectly overridden above)
router.get("/whatsapp", async (req: Request, res: Response) => {
  try {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    console.log("[WhatsApp Webhook] Verification request:", {
      mode,
      token: token ? "***" : undefined,
    });

    if (mode === "subscribe") {
      // Get stored verify token from database
      const db = await getDb();
      if (!db) {
        return res.status(500).send("Database not available");
      }

      // Buscar configuração da tabela integration_settings
      const config = await db
        .select()
        .from(integrationSettings)
        .where(eq(integrationSettings.integrationType, "whatsapp_business"))
        .limit(1);

      if (config.length === 0) {
        console.log("[WhatsApp Webhook] No configuration found");
        return res.status(403).send("No configuration found");
      }

      // Parse config JSON
      const configData =
        typeof config[0].config === "string"
          ? JSON.parse(config[0].config)
          : config[0].config;
      const storedToken = configData.webhookVerifyToken;

      if (token === storedToken) {
        console.log("[WhatsApp Webhook] Verification successful");
        return res.status(200).send(challenge);
      } else {
        console.log("[WhatsApp Webhook] Token mismatch");
        return res.status(403).send("Verification token mismatch");
      }
    }

    res.status(400).send("Invalid verification request");
  } catch (error) {
    console.error("[WhatsApp Webhook] Verification error:", error);
    res.status(500).send("Internal server error");
  }
});

async function handleEvolutionWebhook(req: Request, res: Response) {
  try {
    const apikey = req.query.apikey || '';
    console.log("🔵 [Evolution Handler] ENTRY method:", req.method, "path:", req.path, "apikey:", String(apikey).substring(0, 30));

    // RESPOSTA IMEDIATA - não bloquear o Evolution
    res.status(200).send("EVENT_RECEIVED");

    // Processar em background (não usar await para não bloquear)
    // Usar Promise.resolve para garantir que erros sejam capturados
    setImmediate(() => {
      processEvolutionWebhookAsync(req).catch((err) => {
        const body = req.body;
        console.error("🔴 [Evolution Webhook] Background CRASH:", err?.message || String(err));
        if (err?.stack) console.error("🔴 [Evolution Webhook] STACK:", err.stack);
      });
    });
  } catch (error) {
    console.error("🔴 [Evolution Webhook] Handler CRASH:", error?.message || String(error));
    try { res.status(200).send("EVENT_RECEIVED"); } catch (_) {}
  }
}

async function processEvolutionWebhookAsync(req: Request) {
  const body = req.body;
  try {
    const fullUrl = `${req.protocol}://${req.get("host")}${req.originalUrl}`;

    // [fix-flood] Log minimo — o volume alto de logs derrubava o rate limit do Railway.
    console.log("📥 [Webhook] event:", body?.event, "| hasBody:", !!body, "| bodyKeys:", body ? Object.keys(body).join(',') : 'none');

    if (!body || Object.keys(body).length === 0) {
      console.log("[Evolution Webhook] Empty body, returning");
      return;
    }

    // Detectar evento
    let eventName = body?.event || body?.data?.event;
    const queryApikeyRaw = (req.query["apikey"] as string | undefined) || "";
    const apikeyParts = queryApikeyRaw.split("/").filter(Boolean);
    const eventFromQuery = apikeyParts.length > 1 ? apikeyParts.slice(1).join("/") : "";
    if (!eventName && eventFromQuery) {
      eventName = eventFromQuery;
    }
    if (!eventName) {
      const urlParts = fullUrl.split("/evolution")[1] || "";
      const m = urlParts.match(/\/([a-z0-9_-]+)$/i);
      if (m?.[1]) {
        eventName = m[1];
      }
    }

    if (!eventName) {
      console.log("[Evolution Webhook] Event name not detected, ignoring");
      return;
    }

    console.log("2. [Evolution Webhook] ✅ Evento detectado:", eventName);

    // ==========================================
    // 🚫 BLOQUEIO DE GRUPOS - Early Return
    // ==========================================
    // Extrair remoteJid (identificador da conversa) de várias estruturas possíveis
    const remoteJid =
      body?.data?.key?.remoteJid ||
      body?.data?.messages?.[0]?.key?.remoteJid ||
      body?.data?.remoteJid ||
      body?.data?.message?.key?.remoteJid ||
      "";

    if (remoteJid.includes("@g.us")) {
      console.log(`🚫 [Grupos] Mensagem de grupo ignorada: ${remoteJid}`);
      return; // Não processar nada, silenciosamente
    }

    // ==========================================
    // 🎯 FILTRAGEM CRÍTICA - PROCESSAR APENAS MENSAGENS
    // ==========================================
    const normalizedEvent = eventName.toLowerCase().replace(/[-.]/g, "_");

    // Aceitar variações de eventos de mensagem
    const allowedEvents = ["messages_upsert", "messages_update", "send_message", "contacts_update", "connection_update", "chats_update"];
    
    // Ignorar TUDO que não for mensagem nova
    if (!allowedEvents.includes(normalizedEvent)) {
      console.log(`[Evolution Webhook] ⏭️ Ignoring event type: ${eventName} (normalized: ${normalizedEvent})`);
      return;
    }

    console.log("[Evolution Webhook] ✅ Event approved for processing");

    // A partir daqui, processamos APENAS mensagens.upsert
    const db = await getDb();
    if (!db) {
      console.error("[Evolution Webhook] ❌ Database not available");
      return;
    }
    console.log("[Evolution Webhook] ✅ DB connected");

    // Extrair apikey da URL (suportar webhook_by_events: apikey/event-name)
    const [configRow] = await db
      .select()
      .from(integrationSettings)
      .where(eq(integrationSettings.integrationType, "evolution_api"))
      .limit(1);

    if (configRow) {
      const configData =
        typeof configRow.config === "string"
          ? JSON.parse(configRow.config)
          : configRow.config;
      const expectedApiKey = configData.apiKey || configData.accessToken;

      // Extrair apenas o primeiro segmento antes de "/" (para webhook_by_events)
      const cleanApikey = queryApikeyRaw.split("/")[0].split("@")[0] || "";
      const cleanExpected = expectedApiKey?.split("@")[0] || "";

      // Se há apikey configurada no banco mas não bate com a recebida, logar mas NÃO bloquque
      // Isso permite webhooks de múltiplas instâncias ou mudança de apikey
      if (expectedApiKey && cleanApikey && cleanExpected && cleanApikey !== cleanExpected) {
        console.log("[Evolution Webhook] ⚠️ API key mismatch (continuing anyway):");
        console.log("  Expected:", cleanExpected.substring(0, 5) + "...");
        console.log("  Received:", cleanApikey.substring(0, 5) + "...");
        // NÃO return - permite processamento mesmo com mismatch
      }
    } else {
      console.warn("[Evolution Webhook] ⚠️ No Evolution API config found in database");
    }

    console.log("[Evolution Webhook] 🚀 Starting message processing...");
    // Processar evento de mensagem
    const guardResult = guardHistorico({ ...body, event: eventName });
    console.log("[Evolution Webhook] 🛡️ guardHistorico returned:", guardResult);
    if (guardResult) return;
    console.log("[Evolution Webhook] 🔄 Calling processEvolutionWebhook...");
    await processEvolutionWebhook({ ...body, event: eventName });
    console.log("[Evolution Webhook] ✅ Message processing completed");
  } catch (error) {
    console.error("[Evolution Webhook] 💥 Unhandled error:", error);
    throw error;
  }
}

/**
 * Process WhatsApp webhook payload
 * Extracts message data and saves to database
 */
async function processWhatsAppWebhook(body: unknown) {
  try {
    const db = await getDb();
    if (!db) {
      throw new Error("Database not available");
    }

    // WhatsApp webhook structure:
    // body.entry[].changes[].value.messages[]
    if (!body.entry || !Array.isArray(body.entry)) {
      console.log("[WhatsApp] No entries in payload");
      return;
    }

    for (const entry of body.entry) {
      const changes = entry.changes;
      if (!changes || !Array.isArray(changes)) continue;

      for (const change of changes) {
        const value = change.value;
        if (!value || !value.messages) continue;

        const messages = value.messages;
        const contacts = value.contacts || [];

        for (const message of messages) {
          const messageId = message.id;
          const from = message.from;
          const timestamp = parseInt(message.timestamp, 10);
          const type = message.type;

          // Get sender name from contacts array
          const contact = contacts.find((c: unknown) => c.wa_id === from);
          const fromName = contact?.profile?.name || null;

          // Extract message content based on type
          let messageText = null;
          let mediaUrl = null;
          let mediaId = null;
          let mimeType = null;
          let caption = null;
          let latitude = null;
          let longitude = null;
          let fileName = null;
          let fileSize: number | null = null;

          switch (type) {
            case "text":
              messageText = message.text?.body || null;
              break;
            case "image":
              mediaId = message.image?.id || null;
              caption = message.image?.caption || null;
              mimeType = message.image?.mime_type || null;
              fileName = message.image?.file_name || null;
              fileSize = message.image?.file_size ? parseInt(message.image.file_size) : null;
              break;
            case "audio":
              mediaId = message.audio?.id || null;
              mimeType = message.audio?.mime_type || null;
              fileName = message.audio?.file_name || null;
              fileSize = message.audio?.file_size ? parseInt(message.audio.file_size) : null;
              break;
            case "video":
              mediaId = message.video?.id || null;
              caption = message.video?.caption || null;
              mimeType = message.video?.mime_type || null;
              fileName = message.video?.file_name || null;
              fileSize = message.video?.file_size ? parseInt(message.video.file_size) : null;
              break;
            case "document":
              mediaId = message.document?.id || null;
              caption = message.document?.caption || null;
              mimeType = message.document?.mime_type || null;
              fileName = message.document?.file_name || null;
              fileSize = message.document?.file_size ? parseInt(message.document.file_size) : null;
              break;
            case "location":
              latitude = message.location?.latitude || null;
              longitude = message.location?.longitude || null;
              break;
            case "sticker":
              mediaId = message.sticker?.id || null;
              mimeType = message.sticker?.mime_type || null;
              fileName = message.sticker?.file_name || null;
              fileSize = message.sticker?.file_size ? parseInt(message.sticker.file_size) : null;
              break;
            case "reaction":
              messageText = (message as any)?.reactionMessage?.text || (message as any)?.reaction?.emoji || null;
              // Capturar ID da mensagem original + emoji para atualizar a coluna reaction
              reactionTargetId = (message as any)?.reactionMessage?.key?.id || (message as any)?.reaction?.key?.id || null;
              reactionEmoji = (message as any)?.reactionMessage?.text || (message as any)?.reaction?.emoji || null;
              break;
            case "contact":
              messageText = JSON.stringify(message.contacts || []);
              break;
            default:
              console.log(`[WhatsApp] Unknown message type: ${type}`);
          }

          
          // 🎯 REAÇÃO: atualizar a mensagem original em vez de criar mensagem "[Reacao]"
          if (messageType === "reaction" && reactionTargetId && reactionEmoji) {
            try {
              const target = await db.query.conversationMessages.findFirst({
                where: (cm, { eq }) => eq(cm.externalId, reactionTargetId),
              });
              if (target) {
                await db.update(conversationMessages).set({ reaction: reactionEmoji }).where(eq(conversationMessages.id, target.id));
                console.log("[Webhook] ✅ Reação " + reactionEmoji + " aplicada à mensagem " + reactionTargetId);
              } else {
                console.log("[Webhook] ⚠️ Mensagem original " + reactionTargetId + " não encontrada para reação");
              }
            } catch (reactionErr) {
              console.error("[Webhook] Erro ao aplicar reação:", reactionErr);
            }
            // UPDATE_REACTION
            return;
          }

          const existing = await getReceivedMessageByExternalId(
            messageId,
            "whatsapp"
          );
          if (existing) {
            console.log(`[WhatsApp] Duplicate message ${messageId} ignored`);
            return;
          }

          // Save to database (idempotent - ignore duplicates)
          try {
            await db.insert(receivedMessages).values({
              provider: "whatsapp",
              externalId: messageId,
              remoteJid: remoteJid || null,
              fromNumber: from,
              fromName: fromName,
              messageType: [
                "text",
                "image",
                "audio",
                "video",
                "document",
                "location",
                "contact",
                "sticker",
                "reaction",
              ].includes(type)
                ? (type as any)
                : "unknown",
              messageText,
              mediaUrl,
              mediaId,
              mimeType,
              caption,
              latitude: latitude ? latitude.toString() : null,
              longitude: longitude ? longitude.toString() : null,
              timestamp,
              rawPayload: JSON.stringify(message),
              processed: 0,
              });
          } catch (e: unknown) {
            if (!e.message.includes('Duplicate entry') && !e.message.includes('already exists')) {
              throw e;
            }
            console.log(`[WhatsApp] Duplicate message ${messageId} ignored (onConflict)`);
          }

          // Check if this might be a survey response (single digit 1-5)
          // Survey responses should NOT be inserted into conversationMessages
          // They will be processed by the chatbot and saved to survey_responses table
          const isPossibleSurveyResponse =
            type === "text" &&
            messageText &&
            /^\s*[1-5]\s*$/.test(messageText.trim());

          if (!isPossibleSurveyResponse) {
            // Only insert non-survey messages into conversationMessages
            await ingestInboundConversationMessage({
              provider: "whatsapp",
              fromNumber: from,
              fromName,
              messageType: [
                "text",
                "image",
                "audio",
                "video",
                "document",
                "location",
                "contact",
                "sticker",
                "reaction",
              ].includes(type)
                ? type
                : "unknown",
              messageText,
              caption,
              mediaUrl,
              mediaId,
              mimeType,
              fileName,
              fileSize,
              externalId: messageId, // Add this to trigger S3 download
              createdAt: new Date(),
            });
            console.log(
              `[WhatsApp] Saved message ${messageId} from ${from} to conversation`
            );
          } else {
            console.log(
              `[WhatsApp] Message ${messageId} from ${from} appears to be a survey response, not inserting into conversation`
            );
          }
        }
      }
    }
  } catch (error) {
    console.error("[WhatsApp] Processing error:", error);
    throw error;
  }
}

/**
 * Process Meta WhatsApp Business API webhook payload
 * Handles: messages (inbound), statuses (delivery/read), contacts (profile updates)
 */
async function processMetaWhatsAppWebhook(body: unknown) {
  try {
    const db = await getDb();
    if (!db) {
      throw new Error("Database not available");
    }

    // Meta webhook structure:
    // body.entry[].changes[].value.{messages, statuses, contacts}[]
    if (!body.entry || !Array.isArray(body.entry)) {
      console.log("[Meta WhatsApp] No entries in payload");
      return;
    }

    for (const entry of body.entry) {
      const changes = entry.changes;
      if (!changes || !Array.isArray(changes)) continue;

      for (const change of changes) {
        const value = change.value;
        if (!value) continue;

        const phoneNumberId = value.metadata?.phone_number_id;
        const displayPhoneNumber = value.metadata?.display_phone_number;

        // ==========================================
        // 1. PROCESS INBOUND MESSAGES
        // ==========================================
        if (value.messages && Array.isArray(value.messages)) {
          const messages = value.messages;
          const contacts = value.contacts || [];

          for (const message of messages) {
            const messageId = message.id;
            const from = message.from;
            const timestamp = parseInt(message.timestamp, 10);
            const type = message.type;

            // Get sender name from contacts array
            const contact = contacts.find((c: unknown) => c.wa_id === from);
            const fromName = contact?.profile?.name || null;

            // Check for duplicate
            const existing = await getReceivedMessageByExternalId(messageId, "whatsapp");
            if (existing) {
              console.log(`[Meta WhatsApp] Duplicate message ${messageId} ignored`);
              continue;
            }

            // Save to received_messages (idempotent)
            try {
              await db.insert(receivedMessages).values({
                provider: "whatsapp",
                externalId: messageId,
                remoteJid: `${from}@s.whatsapp.net`,
                fromNumber: from,
                fromName,
                messageType: [
                  "text", "image", "audio", "video", "document",
                  "location", "contact", "sticker", "reaction",
                  "order", "interactive", "button", "system"
                ].includes(type) ? type : "unknown",
                messageText: null, // Will be set per type below
                mediaUrl: null,
                mediaId: null,
                mimeType: null,
                caption: null,
                latitude: null,
                longitude: null,
                timestamp,
                rawPayload: JSON.stringify(message),
                processed: 0,
              });
            } catch (e: unknown) {
              if (!String(e).includes('Duplicate entry') && !String(e).includes('already exists')) {
                throw e;
              }
              console.log(`[Meta WhatsApp] Duplicate message ${messageId} ignored (onConflict)`);
            }

            // Extract content based on type
            let messageText: string | null = null;
            let mediaUrl: string | null = null;
            let mediaId: string | null = null;
            let mimeType: string | null = null;
            let caption: string | null = null;
            let latitude: string | null = null;
            let longitude: string | null = null;
            let fileName: string | null = null;
            let fileSize: number | null = null;

            switch (type) {
              case "text":
                messageText = message.text?.body || null;
                break;
              case "image":
                mediaId = message.image?.id || null;
                caption = message.image?.caption || null;
                mimeType = message.image?.mime_type || null;
                fileName = message.image?.file_name || null;
                fileSize = message.image?.file_size ? parseInt(message.image.file_size) : null;
                break;
              case "audio":
                mediaId = message.audio?.id || null;
                mimeType = message.audio?.mime_type || null;
                fileName = message.audio?.file_name || null;
                fileSize = message.audio?.file_size ? parseInt(message.audio.file_size) : null;
                break;
              case "video":
                mediaId = message.video?.id || null;
                caption = message.video?.caption || null;
                mimeType = message.video?.mime_type || null;
                fileName = message.video?.file_name || null;
                fileSize = message.video?.file_size ? parseInt(message.video.file_size) : null;
                break;
              case "document":
                mediaId = message.document?.id || null;
                caption = message.document?.caption || null;
                mimeType = message.document?.mime_type || null;
                fileName = message.document?.file_name || null;
                fileSize = message.document?.file_size ? parseInt(message.document.file_size) : null;
                break;
              case "location":
                latitude = message.location?.latitude?.toString() || null;
                longitude = message.location?.longitude?.toString() || null;
                break;
              case "sticker":
                mediaId = message.sticker?.id || null;
                mimeType = message.sticker?.mime_type || null;
                fileName = message.sticker?.file_name || null;
                fileSize = message.sticker?.file_size ? parseInt(message.sticker.file_size) : null;
                break;
              case "reaction":
                messageText = message.reaction?.emoji || null;
                // Could update original message with reaction here
                break;
              case "contact":
                messageText = JSON.stringify(message.contacts || []);
                break;
              case "interactive":
                // Button reply, list reply, etc.
                if (message.interactive?.type === "button_reply") {
                  messageText = message.interactive.button_reply?.title || message.interactive.button_reply?.id || null;
                } else if (message.interactive?.type === "list_reply") {
                  messageText = message.interactive.list_reply?.title || message.interactive.list_reply?.id || null;
                }
                break;
              case "order":
                messageText = JSON.stringify(message.order || {});
                break;
              case "system":
                messageText = message.system?.body || null;
                break;
              default:
                console.log(`[Meta WhatsApp] Unknown message type: ${type}`);
            }

            // Check if survey response (single digit 1-5)
            const isPossibleSurveyResponse =
              type === "text" && messageText && /^\s*[1-5]\s*$/.test(messageText.trim());

            if (!isPossibleSurveyResponse) {
              // Insert into conversation_messages for chat UI
              await ingestInboundConversationMessage({
                provider: "whatsapp",
                fromNumber: from,
                fromName,
                messageType: [
                  "text", "image", "audio", "video", "document",
                  "location", "contact", "sticker", "reaction",
                  "interactive", "order", "system"
                ].includes(type) ? type : "unknown",
                messageText,
                caption,
                mediaUrl,
                mediaId,
                mimeType,
                fileName,
                fileSize,
                externalId: messageId,
                createdAt: new Date(),
              });
              console.log(`[Meta WhatsApp] Saved message ${messageId} from ${from} to conversation`);
            } else {
              console.log(`[Meta WhatsApp] Message ${messageId} from ${from} appears to be a survey response`);
            }
          }
        }

        // ==========================================
        // 2. PROCESS MESSAGE STATUSES (sent/delivered/read/failed)
        // ==========================================
        if (value.statuses && Array.isArray(value.statuses)) {
          for (const status of value.statuses) {
            const statusMessageId = status.id;
            const statusType = status.status; // sent, delivered, read, failed
            const statusTimestamp = parseInt(status.timestamp, 10);
            const recipientId = status.recipient_id;
            const conversationId = status.conversation?.id;

            console.log(`[Meta WhatsApp] Status update: ${statusMessageId} -> ${statusType}`);

            // Update conversation_messages status
            try {
              const { conversationMessages } = await import("../drizzle/schema");
              const { eq } = await import("drizzle-orm");

              // Find message by externalId
              const msg = await db.query.conversationMessages.findFirst({
                where: (cm, { eq }) => eq(cm.externalId, statusMessageId),
              });

              if (msg) {
                await db.update(conversationMessages)
                  .set({
                    // Store status in metadata or add status column if needed
                    metadata: JSON.stringify({
                      ...(typeof msg.metadata === 'string' ? JSON.parse(msg.metadata) : msg.metadata || {}),
                      metaStatus: statusType,
                      metaStatusTimestamp: statusTimestamp,
                      metaRecipientId: recipientId,
                    }),
                  })
                  .where(eq(conversationMessages.id, msg.id));
                console.log(`[Meta WhatsApp] Updated message ${msg.id} status to ${statusType}`);
              }
            } catch (statusErr) {
              console.error("[Meta WhatsApp] Failed to update message status:", statusErr);
            }

            // If failed, log error details
            if (statusType === "failed" && status.errors) {
              console.error(`[Meta WhatsApp] Message failed: ${statusMessageId}`, status.errors);
            }
          }
        }

        // ==========================================
        // 3. PROCESS CONTACTS (profile updates)
        // ==========================================
        if (value.contacts && Array.isArray(value.contacts)) {
          for (const contact of value.contacts) {
            const waId = contact.wa_id;
            const profileName = contact.profile?.name;

            if (waId && profileName) {
              // Update customer name if we have this contact
              try {
                const { customers } = await import("../drizzle/schema");
                const { eq } = await import("drizzle-orm");
                
                const existingCustomer = await db.query.customers.findFirst({
                  where: (c, { eq }) => eq(c.phone, waId),
                });
                
                if (existingCustomer && (!existingCustomer.name || existingCustomer.name !== profileName)) {
                  await db.update(customers)
                    .set({ name: profileName })
                    .where(eq(customers.id, existingCustomer.id));
                  console.log(`[Meta WhatsApp] Updated customer ${existingCustomer.id} name to ${profileName}`);
                }
              } catch (contactErr) {
                console.error("[Meta WhatsApp] Failed to update contact:", contactErr);
              }
            }
          }
        }
      }
    }
  } catch (error) {
    console.error("[Meta WhatsApp] Processing error:", error);
    throw error;
  }
}

/**
 * Process Instagram webhook payload
 * Extracts message data and saves to database
 */

async function downloadMediaToBuffer(url: string): Promise<Buffer | null> {
  try {
    console.log("[downloadMediaToBuffer] Downloading:", url.substring(0, 100));
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; FarmaFrancisBot/1.0)",
      },
    });
    if (!response.ok) {
      console.error("[downloadMediaToBuffer] HTTP error:", response.status, response.statusText);
      return null;
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch (err) {
    console.error("[downloadMediaToBuffer] Download failed:", err);
    return null;
  }
}

async function processInstagramWebhook(body: unknown) {
  try {
    const db = await getDb();
    if (!db) {
      throw new Error("Database not available");
    }

    // Instagram webhook structure:
    // body.entry[].messaging[]
    if (!body.entry || !Array.isArray(body.entry)) {
      console.log("[Instagram] No entries in payload");
      return;
    }

    for (const entry of body.entry) {
      const messaging = entry.messaging;
      if (!messaging || !Array.isArray(messaging)) continue;

      for (const event of messaging) {
        const sender = event.sender?.id;
        const recipient = event.recipient?.id;
        const timestamp = event.timestamp;
        const message = event.message;

        if (!message || !sender) continue;

        const messageId = message.mid;
        let text = message.text || null;

        // Extract attachments
        let mediaUrl = null;
        let mediaId = null;
        let mimeType = null;
        let messageType: unknown = "text";

        if (message.attachments && Array.isArray(message.attachments)) {
          const attachment = message.attachments[0];
          const type = attachment.type;
          const payload = attachment.payload;

          messageType =
            type === "image"
              ? "image"
              : type === "video"
                ? "video"
                : type === "audio"
                  ? "audio"
                  : type === "file"
                    ? "document"
                    : type === "story"
                      ? "image"
                      : type === "story_template"
                        ? "image"
                        : type === "fallback"
                          ? "image"
                          : "unknown";

          let rawMediaUrl = payload?.url || null;

          // Download and upload to R2 for Instagram media URLs (hotlink protection)
          // NOW WITH: Full validation (magic bytes, size, hashes) + retry
          if (rawMediaUrl && !cleanR2Url(rawMediaUrl)) {
            try {
              const { downloadWithValidation } = await import("./services/media-validator");
              const { uploadToR2 } = await import("./r2-client");
              
              const validated = await downloadWithValidation(rawMediaUrl, { 
                expectedMimeType: attachment.mime_type || undefined,
                maxRetries: 3,
              });
              
              const fileName = rawMediaUrl.split("/").pop() || "instagram-media";
              const uploadResult = await uploadToR2(validated.buffer, fileName, validated.mimeType);
              rawMediaUrl = uploadResult.url;
              console.log("[Instagram] ✅ Mídia validada e upada para R2:", { 
                url: rawMediaUrl, 
                etag: uploadResult.etag, 
                size: uploadResult.size,
                mime: validated.mimeType 
              });
            } catch (downloadErr) {
              console.error("[Instagram] ❌ Falha ao baixar/validar/upload mídia:", downloadErr);
            }
          }

          mediaUrl = cleanR2Url(rawMediaUrl) || rawMediaUrl;

          // Priority for story caption (Instagram may send text in caption field)
          const storyCaption = attachment.caption || attachment.story_caption || null;
          if (storyCaption) {
            text = text || storyCaption;
          }
        }

        // Story reply: cliente respondeu a um story. O Instagram envia a imagem do
        // story em message.reply_to.story (NÃO em attachments). Precisamos anexar
        // essa imagem como mídia e manter o texto digitado embaixo.
        if (!mediaUrl && message.reply_to && message.reply_to.story) {
          const storyUrl =
            message.reply_to.story.url ||
            message.reply_to.story.cdn_url ||
            message.reply_to.story.link ||
            null;
          if (storyUrl) {
            let rawStoryUrl = storyUrl;
            // Download + upload to R2 (Instagram story URLs expire / hotlink-protected)
            // NOW WITH: Full validation + retry
            if (!cleanR2Url(rawStoryUrl)) {
              try {
                const { downloadWithValidation } = await import("./services/media-validator");
                const { uploadToR2 } = await import("./r2-client");
                
                const validated = await downloadWithValidation(rawStoryUrl, { 
                  maxRetries: 3,
                });
                
                const fileName = `story-${messageId || Date.now()}.${validated.extension}`;
                const uploadResult = await uploadToR2(validated.buffer, fileName, validated.mimeType);
                rawStoryUrl = uploadResult.url;
                console.log("[Instagram] ✅ Story image validada e upada para R2:", { 
                  url: rawStoryUrl, 
                  etag: uploadResult.etag, 
                  size: uploadResult.size,
                  mime: validated.mimeType 
                });
              } catch (storyErr) {
                console.error("[Instagram] ❌ Falha ao baixar/validar/upload story image:", storyErr);
              }
            }
            mediaUrl = cleanR2Url(rawStoryUrl) || rawStoryUrl;
            messageType = "image";
            // texto digitado pelo cliente já está em `text` e será exibido embaixo da imagem
            console.log("[Instagram] Story reply detected — attaching story image + reply text");
          }
        }

        // Buscar foto de perfil do cliente (com cache) para exibir na tela de conversas
        let profilePic: string | null = null;
        try {
          profilePic = await resolveProfilePic("instagram", sender);
        } catch (picErr) {
          console.warn("[Instagram] Could not resolve profile pic:", (picErr as Error).message);
        }

        
          // 🎯 REAÇÃO: atualizar a mensagem original em vez de criar mensagem "[Reacao]"
          if (messageType === "reaction" && reactionTargetId && reactionEmoji) {
            try {
              const target = await db.query.conversationMessages.findFirst({
                where: (cm, { eq }) => eq(cm.externalId, reactionTargetId),
              });
              if (target) {
                await db.update(conversationMessages).set({ reaction: reactionEmoji }).where(eq(conversationMessages.id, target.id));
                console.log("[Webhook] ✅ Reação " + reactionEmoji + " aplicada à mensagem " + reactionTargetId);
              } else {
                console.log("[Webhook] ⚠️ Mensagem original " + reactionTargetId + " não encontrada para reação");
              }
            } catch (reactionErr) {
              console.error("[Webhook] Erro ao aplicar reação:", reactionErr);
            }
            // UPDATE_REACTION
            return;
          }

          const existing = await getReceivedMessageByExternalId(
          messageId,
          "instagram"
        );
        if (existing) {
          console.log(`[Instagram] Duplicate message ${messageId} ignored`);
          continue;
        }

        // Save to database (idempotent - ignore duplicates)
        try {
          await db.insert(receivedMessages).values({
            provider: "instagram",
            externalId: messageId,
            fromNumber: sender,
            fromName: null, // Instagram doesn't provide name in webhook
            fromProfilePic: profilePic,
            messageType,
            messageText: text,
            mediaUrl,
            mediaId,
            mimeType,
            caption: null,
            latitude: null,
            longitude: null,
            timestamp,
            rawPayload: JSON.stringify(event),
            processed: 0,
            });
        } catch (e: unknown) {
          // Se erro de duplicidade e onConflict não suportado ou falhou, ignorar silenciosamente
          if (!e.message.includes('Duplicate entry') && !e.message.includes('already exists')) {
            throw e;
          }
          console.log(`[Instagram] Duplicate message ${messageId} ignored (onConflict)`);
        }

        // Check if this might be a survey response (single digit 1-5)
        const isPossibleSurveyResponse =
          messageType === "text" && text && /^\s*[1-5]\s*$/.test(text.trim());

        if (!isPossibleSurveyResponse) {
          await ingestInboundConversationMessage({
            provider: "instagram",
            fromNumber: sender,
            fromName: null,
            messageType,
            messageText: text,
            caption: null,
            mediaUrl,
            mediaId: null,
            mimeType,
            externalId: messageId, // Add this to trigger S3 download
            createdAt: new Date(),
          });
          console.log(
            `[Instagram] Saved message ${messageId} from ${sender} to conversation`
          );
        } else {
          console.log(
            `[Instagram] Message ${messageId} from ${sender} appears to be a survey response, not inserting into conversation`
          );
        }
      }
    }
  } catch (error) {
    console.error("[Instagram] Processing error:", error);
    throw error;
  }
}

function extractEvolutionMessage(body: unknown) {
  const payload = body?.data || body?.payload || body;
  const messageEntry =
    payload?.message ||
    payload?.messages?.[0] ||
    payload?.messages?.[0]?.message ||
    payload?.data?.messages?.[0] ||
    payload?.data?.message ||
    payload?.message ||
    body?.message;

  const key =
    payload?.key ||
    payload?.data?.key ||
    payload?.message?.key ||
    messageEntry?.key ||
    messageEntry?.message?.key;

  const fromMe = key?.fromMe ?? messageEntry?.key?.fromMe ?? payload?.fromMe;
  const remoteJid =
    key?.remoteJid ||
    messageEntry?.key?.remoteJid ||
    payload?.remoteJid ||
    payload?.from;
  const pushName =
    payload?.pushName ||
    payload?.senderName ||
    payload?.contact?.name ||
    messageEntry?.pushName;
  const message = messageEntry?.message || messageEntry;

  return {
    message,
    remoteJid,
    pushName,
    fromMe,
    messageId: key?.id || payload?.id || messageEntry?.id,
  };
}

function parseEvolutionMessageContent(message: unknown, rawMessageType?: string, contextInfoFromData?: unknown) {
  if (!message)
    return {
      type: "unknown",
      text: null,
      caption: null,
      mediaUrl: null,
      mimeType: null,
      fileName: null,
      fileSize: null,
      // Reply/Quoted fields
      replyToExternalId: null,
      replyToContent: null,
    };

  // ===========================================
  // 🎯 DESEMPACOTAMENTO DE VIEW ONCE E OUTROS WRAPPERS
  // O WhatsApp (Baileys) encapsula mídias em viewOnceMessage, viewOnceMessageV2, etc.
  // Precisamos extrair a mensagem real desses wrappers
  // ===========================================
  const actualMessage = 
    message.viewOnceMessage?.message ||
    message.viewOnceMessageV2?.message ||
    message.viewOnceMessageV2Extension?.message ||
    message.documentWithCaptionMessage?.message ||
    message;

// 🎯 EXTRAIR TEXTO - Para respostas a stories, texto está em message.conversation
  // Para mensagens de texto normais, também está em message.conversation ou extendedTextMessage.text
let text: string | null = null;
if (message.conversation) {
    text = message.conversation;
} else if (message.extendedTextMessage?.text) {
    text = message.extendedTextMessage.text;
}

  // ===========================================
  // 🎯 PRIORIDADE 1: Usar messageType da Evolution API
  // A Evolution envia o tipo exato em payload.data.messageType
  // ===========================================
  let typeToSave = 'text';
  if (rawMessageType) {
    if (rawMessageType === 'imageMessage') typeToSave = 'image';
    else if (rawMessageType === 'audioMessage') typeToSave = 'audio';
    else if (rawMessageType === 'videoMessage') typeToSave = 'video';
    else if (rawMessageType === 'documentMessage') typeToSave = 'document';
    else if (rawMessageType === 'conversation') typeToSave = 'text';
    else if (rawMessageType === 'extendedTextMessage') typeToSave = 'text';
    else if (rawMessageType === 'stickerMessage') typeToSave = 'sticker';
    else if (rawMessageType === 'locationMessage') typeToSave = 'location';
    else if (rawMessageType === 'contactMessage') typeToSave = 'contact';
    else if (rawMessageType === 'reactionMessage') typeToSave = 'reaction';
  }

  // ===========================================
  // 🎯 PRIORIDADE 2: Extrair mimetype específico baseado no tipo
  // ===========================================
  let mimeType: string | null = null;
  
  // Primeiro: tentar mimetype do tipo específico (documentMessage, imageMessage, etc)
  if (typeToSave === 'image' && actualMessage.imageMessage?.mimetype) {
    mimeType = actualMessage.imageMessage.mimetype || actualMessage.imageMessage.mimeType || null;
  } else if (typeToSave === 'video' && actualMessage.videoMessage?.mimetype) {
    mimeType = actualMessage.videoMessage.mimetype || actualMessage.videoMessage.mimeType || null;
  } else if (typeToSave === 'audio' && actualMessage.audioMessage?.mimetype) {
    mimeType = actualMessage.audioMessage.mimetype || actualMessage.audioMessage.mimeType || null;
  } else if (typeToSave === 'document' && actualMessage.documentMessage?.mimetype) {
    mimeType = actualMessage.documentMessage.mimetype || actualMessage.documentMessage.mimeType || null;
  } else if (typeToSave === 'sticker' && actualMessage.stickerMessage?.mimetype) {
    mimeType = actualMessage.stickerMessage.mimetype || actualMessage.stickerMessage.mimeType || null;
  }
  
  // Fallback 1: mimetype genérico na mensagem
  if (!mimeType) {
    mimeType = message.mimetype || message.mimeType || message.fileMimeType || null;
  }

  // ===========================================
  // 🎯 PRIORIDADE 2.5: Extrair fileName específico por tipo
  // ===========================================
  let fileName: string | null = null;
  
  // Priorizar fileName do tipo específico (documentMessage, imageMessage, etc)
  if (typeToSave === 'image' && actualMessage.imageMessage?.fileName) {
    fileName = actualMessage.imageMessage.fileName;
  } else if (typeToSave === 'video' && actualMessage.videoMessage?.fileName) {
    fileName = actualMessage.videoMessage.fileName;
  } else if (typeToSave === 'audio' && actualMessage.audioMessage?.fileName) {
    fileName = actualMessage.audioMessage.fileName;
  } else if (typeToSave === 'document' && actualMessage.documentMessage) {
    // Documentos: fileName ou title (title é fallback comum)
    fileName = actualMessage.documentMessage.fileName || actualMessage.documentMessage.title || null;
  } else if (typeToSave === 'sticker' && actualMessage.stickerMessage?.fileName) {
    fileName = actualMessage.stickerMessage.fileName;
  }
  
  // Fallback: usar message.fileName genérico
  if (!fileName) {
    fileName = message.fileName || null;
  }

  // Se ainda não temos fileName mas temos tipo, gerar nome padrão
  if (!fileName) {
    const typeNames: Record<string, string> = {
      image: 'imagem',
      video: 'video',
      audio: 'audio',
      document: 'documento',
      sticker: 'sticker',
      location: 'localizacao',
      contact: 'contato',
      reaction: 'reacao'
    };
    fileName = `${typeNames[typeToSave] || 'arquivo'}_${Date.now()}`;
  }
  if (!mimeType && fileName) {
    const ext = fileName.split('.').pop()?.toLowerCase();
    const mimeMap: Record<string, string> = {
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
      gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
      mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', avi: 'video/x-msvideo',
      mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac',
      pdf: 'application/pdf', doc: 'application/msword',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      xls: 'application/vnd.ms-excel',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ppt: 'application/vnd.ms-powerpoint',
      pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    };
    mimeType = mimeMap[ext || ''] || null;
  }

  // 🎯 BLINDAGEM PARA DOCUMENTOS ENCAPSULADOS (documentWithCaptionMessage)
  // O WhatsApp às vezes envia documentos com legenda dentro de documentWithCaptionMessage
  // Nesse caso, o documentMessage original fica aninhado: documentWithCaptionMessage.actualMessage.documentMessage
  // Precisamos re-extrair fileName e mimeType diretamente do documento real
  const docWrapper = message.documentWithCaptionMessage;
  if (docWrapper?.message?.documentMessage) {
    const realDoc = docWrapper.actualMessage.documentMessage;
    // Sobrescrever fileName e mimeType com os valores reais do documento
    if (realDoc.fileName) fileName = realDoc.fileName;
    else if (realDoc.title) fileName = realDoc.title;
    
    // Se o mimeType não foi capturado ou é genérico, tentar do documento real
    if (!mimeType || mimeType === 'application/octet-stream') {
      mimeType = realDoc.mimetype || realDoc.mimeType || null;
    }
    
    console.log("[Blindagem] documentWithCaptionMessage detectado. fileName extraído:", fileName, "mimeType:", mimeType);
  }

  // ===========================================
  // 🎯 PRIORIDADE 3: Extrair URL (sempre usar message.mediaUrl primeiro)
  // ===========================================
  // 🎯 PRIORIDADE 3: Extrair URL (sempre usar message.mediaUrl primeiro)
  // ===========================================
  let rawUrl: string | null = null;
  
  // Primeiro: message.mediaUrl (URL do R2/Cloudflare) - MAIS IMPORTANTE
  if (message.mediaUrl) {
    rawUrl = message.mediaUrl;
  } else if (typeToSave === 'image' && actualMessage.imageMessage) {
    rawUrl = actualMessage.imageMessage.url || actualMessage.imageMessage.mediaUrl || null;
  } else if (typeToSave === 'video' && actualMessage.videoMessage) {
    rawUrl = actualMessage.videoMessage.url || actualMessage.videoMessage.mediaUrl || null;
  } else if (typeToSave === 'audio' && actualMessage.audioMessage) {
    rawUrl = actualMessage.audioMessage.url || actualMessage.audioMessage.mediaUrl || null;
  } else if (typeToSave === 'document' && actualMessage.documentMessage) {
    rawUrl = actualMessage.documentMessage.url || actualMessage.documentMessage.mediaUrl || null;
  } else if (typeToSave === 'sticker' && actualMessage.stickerMessage) {
    rawUrl = actualMessage.stickerMessage.url || actualMessage.stickerMessage.mediaUrl || null;
  }

// Story reply via conversation (contextInfo na raiz do data)
if (!rawUrl && contextInfoFromData?.quotedMessage?.imageMessage?.url) {
  rawUrl = contextInfoFromData.quotedMessage.imageMessage.url;
  typeToSave = 'image'; } else if (!rawUrl && contextInfoFromData?.quotedMessage?.videoMessage?.url) {
  rawUrl = contextInfoFromData.quotedMessage.videoMessage.url;
  typeToSave = 'video'; }

  // Limpar URL do R2 para obter apenas o caminho relativo
  let mediaUrl = rawUrl ? cleanR2Url(rawUrl) : null;

  // Se não é R2, retornar rawUrl para download posterior
  let needsDownload = rawUrl && !mediaUrl;

  // ===========================================
  // 🎯 Texto e Caption
  // ===========================================
  let caption: string | null = null;

  // ===========================================
  // 🎯 FileSize declaration (moved outside text block)
  // ===========================================
  let fileSize: number | null = message.fileSize ||
    actualMessage.imageMessage?.fileSize ||
    actualMessage.videoMessage?.fileSize ||
    actualMessage.documentMessage?.fileSize ||
    actualMessage.audioMessage?.fileSize ||
    actualMessage.stickerMessage?.fileSize || null;

  // 🎯 Store quotedMessage for later access (needed for mediaKey/directPath)
  const quotedMessage = message.extendedTextMessage?.contextInfo?.quotedMessage || (contextInfoFromData as any)?.quotedMessage;

  // 🎯 EXTRAIR REPLY/QUOTED para mensagens normais (não story)
  // Evolution API envia contextInfo.stanzaId + quotedMessage para replies normais
  let replyToExternalId: string | null = null;
  let replyToContent: string | null = null;
  
  const contextInfoForReply = message.extendedTextMessage?.contextInfo || (contextInfoFromData as any)?.contextInfo || (contextInfoFromData as any);
  if (contextInfoForReply?.stanzaId) {
    replyToExternalId = contextInfoForReply.stanzaId;
    console.log("[Parse] Reply detected - stanzaId:", replyToExternalId);
  }
  
  // Extrair conteúdo da mensagem citada se disponível
  if (quotedMessage) {
    // Para story replies, já temos lógica abaixo
    // Para replies normais, extrair texto se for extendedTextMessage
    if (quotedMessage.extendedTextMessage?.text) {
      replyToContent = quotedMessage.extendedTextMessage.text;
    } else if (quotedMessage.conversation) {
      replyToContent = quotedMessage.conversation;
    } else if (quotedMessage.imageMessage?.caption) {
      replyToContent = quotedMessage.imageMessage.caption;
    } else if (quotedMessage.videoMessage?.caption) {
      replyToContent = quotedMessage.videoMessage.caption;
    } else if (quotedMessage.documentMessage?.caption) {
      replyToContent = quotedMessage.documentMessage.caption;
    } else if (quotedMessage.imageMessage) {
      replyToContent = "[Imagem]";
    } else if (quotedMessage.videoMessage) {
      replyToContent = "[Vídeo]";
    } else if (quotedMessage.audioMessage) {
      replyToContent = "[Áudio]";
    } else if (quotedMessage.documentMessage) {
      replyToContent = "[Documento]";
    } else if (quotedMessage.stickerMessage) {
      replyToContent = "[Sticker]";
    }
    if (replyToContent) {
      console.log("[Parse] Reply content extracted:", replyToContent.substring(0, 50));
    }
  }

  if (typeToSave === 'text' || typeToSave === 'unknown') {
    // Text already set at the start of the function
    if (quotedMessage) {
      console.log("[Parse] Detected quotedMessage in extendedTextMessage (story reply)");
      
      // Detect media type from quoted message
      if (quotedMessage.imageMessage) {
        typeToSave = 'image';
        rawUrl = quotedMessage.imageMessage.url || quotedMessage.imageMessage.mediaUrl || null;
        // Try to get mediaKey/directPath for authenticated download
        const quotedMediaKey = quotedMessage.imageMessage.mediaKey || quotedMessage.imageMessage.directPath || null;
        mimeType = quotedMessage.imageMessage.mimetype || quotedMessage.imageMessage.mimeType || null;
        fileName = quotedMessage.imageMessage.fileName || null;
        fileSize = quotedMessage.imageMessage.fileSize || null;
        caption = quotedMessage.imageMessage.caption || null;
        console.log("[Parse] Story reply with imageMessage detected. mediaKey available:", !!quotedMediaKey);
      } else if (quotedMessage.videoMessage) {
        typeToSave = 'video';
        rawUrl = quotedMessage.videoMessage.url || quotedMessage.videoMessage.mediaUrl || null;
        mimeType = quotedMessage.videoMessage.mimetype || quotedMessage.videoMessage.mimeType || null;
        fileName = quotedMessage.videoMessage.fileName || null;
        fileSize = quotedMessage.videoMessage.fileSize || null;
        caption = quotedMessage.videoMessage.caption || null;
        console.log("[Parse] Story reply with videoMessage detected");
      } else if (quotedMessage.stickerMessage) {
        typeToSave = 'sticker';
        rawUrl = quotedMessage.stickerMessage.url || quotedMessage.stickerMessage.mediaUrl || null;
        mimeType = quotedMessage.stickerMessage.mimetype || quotedMessage.stickerMessage.mimeType || null;
        fileName = quotedMessage.stickerMessage.fileName || null;
        fileSize = quotedMessage.stickerMessage.fileSize || null;
        console.log("[Parse] Story reply with stickerMessage detected");
      } else if (quotedMessage.audioMessage) {
        typeToSave = 'audio';
        rawUrl = quotedMessage.audioMessage.url || quotedMessage.audioMessage.mediaUrl || null;
        mimeType = quotedMessage.audioMessage.mimetype || quotedMessage.audioMessage.mimeType || null;
        fileName = quotedMessage.audioMessage.fileName || null;
        fileSize = quotedMessage.audioMessage.fileSize || null;
        caption = quotedMessage.audioMessage.caption || null;
        console.log("[Parse] Story reply with audioMessage detected");
      } else if (quotedMessage.documentMessage) {
        typeToSave = 'document';
        rawUrl = quotedMessage.documentMessage.url || quotedMessage.documentMessage.mediaUrl || null;
        mimeType = quotedMessage.documentMessage.mimetype || quotedMessage.documentMessage.mimeType || null;
        fileName = quotedMessage.documentMessage.fileName || quotedMessage.documentMessage.title || null;
        fileSize = quotedMessage.documentMessage.fileSize || null;
        caption = quotedMessage.documentMessage.caption || null;
        console.log("[Parse] Story reply with documentMessage detected");
      }
    }

    // ===========================================
    // 🎯 RECALCULAR mediaUrl e needsDownload após story reply
    // Quando o quotedMessage mudar typeToSave/rawUrl, recalcular as variáveis
    // ===========================================
    if (rawUrl && !mediaUrl) {
      mediaUrl = cleanR2Url(rawUrl);
      needsDownload = rawUrl && !mediaUrl;
      console.log("[Parse] Recalculated mediaUrl after story reply:", mediaUrl ? "FOUND" : "needs download");
    }
  } else {
    caption = message.caption || 
              actualMessage.imageMessage?.caption || 
              actualMessage.videoMessage?.caption || 
              actualMessage.documentMessage?.caption || null;
  }

  // ===========================================
  // 🎯 TRATAMENTO DE LOCALIZAÇÃO (Transforma em Link)
  // ===========================================
  const locationMsg = actualMessage?.locationMessage || actualMessage?.liveLocationMessage;
  
  if (locationMsg) {
    const lat = locationMsg.degreesLatitude || locationMsg.latitude;
    const lng = locationMsg.degreesLongitude || locationMsg.longitude;
    
    if (lat && lng) {
      const mapsUrl = `https://maps.google.com/?q=${lat},${lng}`;
      let locationText = `📍 *Localização Recebida:*\n${mapsUrl}`;
      
      if (locationMsg.name) locationText += `\nLocal: ${locationMsg.name}`;
      if (locationMsg.address) locationText += `\nEndereço: ${locationMsg.address}`;
      
      text = locationText;
    }
  }

  // ===========================================
  // 🎯 FileSize (tentar de qualquer fonte)
  // ===========================================
  // Base64 (apenas para imagens, se fornecido)
  const base64 = typeToSave === 'image' ? actualMessage.imageMessage?.base64 || null : null;
  // 🎯 Include quotedMessage mediaKey/directPath for story replies
  const mediaKey = (typeToSave === 'image' && actualMessage.imageMessage?.mediaKey) ||
                   (typeToSave === 'video' && actualMessage.videoMessage?.mediaKey) ||
                   (typeToSave === 'audio' && actualMessage.audioMessage?.mediaKey) ||
                   (typeToSave === 'document' && actualMessage.documentMessage?.mediaKey) ||
                   (typeToSave === 'sticker' && actualMessage.stickerMessage?.mediaKey) ||
                   (typeToSave === 'image' && quotedMessage?.imageMessage?.mediaKey) ||
                   (typeToSave === 'video' && quotedMessage?.videoMessage?.mediaKey) ||
                   (typeToSave === 'audio' && quotedMessage?.audioMessage?.mediaKey) ||
                   (typeToSave === 'document' && quotedMessage?.documentMessage?.mediaKey) ||
                   (typeToSave === 'sticker' && quotedMessage?.stickerMessage?.mediaKey) ||
                   null;
  const directPath = (typeToSave === 'image' && actualMessage.imageMessage?.directPath) ||
                     (typeToSave === 'video' && actualMessage.videoMessage?.directPath) ||
                     (typeToSave === 'audio' && actualMessage.audioMessage?.directPath) ||
                     (typeToSave === 'document' && actualMessage.documentMessage?.directPath) ||
                     (typeToSave === 'sticker' && actualMessage.stickerMessage?.directPath) ||
                     (typeToSave === 'image' && quotedMessage?.imageMessage?.directPath) ||
                     (typeToSave === 'video' && quotedMessage?.videoMessage?.directPath) ||
                     (typeToSave === 'audio' && quotedMessage?.audioMessage?.directPath) ||
                     (typeToSave === 'document' && quotedMessage?.documentMessage?.directPath) ||
                     (typeToSave === 'sticker' && quotedMessage?.stickerMessage?.directPath) ||
                     null;
  const quotedRawUrl = (typeToSave === 'image' && quotedMessage?.imageMessage?.url) ||
                       (typeToSave === 'video' && quotedMessage?.videoMessage?.url) ||
                       (typeToSave === 'audio' && quotedMessage?.audioMessage?.url) ||
                       (typeToSave === 'document' && quotedMessage?.documentMessage?.url) ||
                       null;

  return {
    type: typeToSave as any,
    text,
    caption,
    mediaUrl,
    rawUrl,
    quotedRawUrl,
    needsDownload,
    mimeType,
    fileName,
    fileSize,
    isStoryReply: !!quotedMessage,
    // Reply/Quoted fields
    replyToExternalId,
    replyToContent,
    // Extract reaction data if present (Evolution API sends reactionMessage with key.id + emoji)
    reactionTargetId: (message as any)?.reactionMessage?.key?.id || (message as any)?.reaction?.key?.id || null,
    reactionEmoji: (message as any)?.reactionMessage?.text || (message as any)?.reaction?.emoji || null,
    // Campos extras que podem ser úteis
    ...(base64 && { base64 }),
    ...(mediaKey && { mediaKey }),
    ...(directPath && { directPath }),
  };
}

/**
 * Resolve um remoteJid @lid (Linked Device ID) para o numero real do cliente.
 * O WhatsApp moderno entrega @lid em varios webhooks; o numero real so e obtido
 * consultando a Evolution API (findContacts). Se nao for @lid ou falhar, retorna o original.
 */
async function resolveLidToRealNumber(
  remoteJid: string,
  cfg: { apiUrl?: string; apiKey?: string; instanceName?: string } | null | undefined
): Promise<string> {
  if (!remoteJid.endsWith('@lid')) return remoteJid;
  let base = (cfg?.apiUrl || '');
  if (base.endsWith('/')) base = base.slice(0, -1);
  const key = cfg?.apiKey || '';
  const inst = cfg?.instanceName || 'Meu';
  if (!base || !key) {
    console.log('[LID] Sem config da Evolution para resolver', remoteJid);
    return remoteJid;
  }
  try {
    const res = await fetch(
      base + '/chat/findContacts/' + inst,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: key },
        body: JSON.stringify({ where: { id: remoteJid } }),
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!res.ok) {
      console.log('[LID] findContacts falhou status', res.status, 'para', remoteJid);
      return remoteJid;
    }
    const data = await res.json();
    const list = Array.isArray(data) ? data : (data?.contacts || []);
    for (const c of list) {
      const jid = c?.jid || c?.id || '';
      if (jid.indexOf('@s.whatsapp.net') >= 0 && jid.indexOf('@lid') < 0) {
        console.log('[LID] Resolvido', remoteJid, '->', jid);
        return jid;
      }
    }
    return remoteJid;
  } catch (e) {
    console.log('[LID] Falha ao resolver', remoteJid, ':', (e as Error).message);
    return remoteJid;
  }
}

/**
 * Padrao oficial da Evolution para foto de perfil:
 * POST /chat/fetchProfilePictureUrl/{instance} com { number: remoteJid }
 * retorna { profilePictureUrl }. Aceita @lid direto (Evolution 2.4+ mapeia LID).
 */
async function fetchProfilePictureUrlFromEvolution(
  remoteJid: string,
  cfg: { apiUrl?: string; apiKey?: string; instanceName?: string } | null | undefined
): Promise<string | null> {
  let base = (cfg?.apiUrl || '');
  if (base.endsWith('/')) base = base.slice(0, -1);
  const key = cfg?.apiKey || '';
  const inst = cfg?.instanceName || 'Meu';
  if (!base || !key) return null;
  try {
    const res = await fetch(
      base + '/chat/fetchProfilePictureUrl/' + inst,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: key },
        body: JSON.stringify({ number: remoteJid }),
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!res.ok) {
      console.log('[ProfilePic] fetchProfilePictureUrl status ' + res.status + ' para ' + remoteJid);
      return null;
    }
    const data = await res.json();
    const url = (data && (data.profilePictureUrl || data.url)) || null;
    if (url) console.log('[ProfilePic] URL obtida via fetchProfilePictureUrl para ' + remoteJid);
    return url;
  } catch (e) {
    console.log('[ProfilePic] fetchProfilePictureUrl falhou ' + remoteJid + ': ' + ((e as Error).message || ''));
    return null;
  }
}

// ============================================================
// [PROFILE-PIC-ON-DEMAND] busca a foto sob demanda no messages.upsert,
// NAO depende de contacts.update (que a Evolution emite esporadicamente).
// Resolve @lid -> numero real; throttle 1 tentativa/cliente/6h (in-memory,
// sem nova coluna no DB); in-flight lock; SO grava se houver URL R2 verificada.
// ============================================================
const picAttempts = new Map<number, number>();   // customerId -> lastAttemptMs
const picInFlight = new Set<number>();           // customerId in-flight
const PIC_THROTTLE_MS = 6 * 60 * 60 * 1000;      // 6h

async function maybeFetchProfilePicOnDemand(o: {
  customerId: number;
  remoteJid: string | null | undefined;
  cfg: { apiUrl?: string; apiKey?: string; instanceName?: string } | null | undefined;
  instanceName?: string | null;
}): Promise<void> {
  try {
    const customerId = Number(o.customerId);
    if (!Number.isFinite(customerId) || customerId <= 0) return;

    const rawJid = String(o.remoteJid || '');
    if (!rawJid || rawJid === 'status@broadcast' || rawJid.endsWith('@g.us')) return;

    const now = Date.now();
    const last = picAttempts.get(customerId) || 0;
    if (now - last < PIC_THROTTLE_MS) return;          // trava 6h
    if (picInFlight.has(customerId)) return;           // ja ha uma busca em andamento

    // resolver @lid -> numero real
    let realJid = rawJid;
    try { realJid = await resolveLidToRealNumber(rawJid, o.cfg); } catch { /* keep raw */ }

    picAttempts.set(customerId, now);
    picInFlight.add(customerId);
    try {
      const db = await getDb();
      if (!db) return;

      // ja tem foto (R2)? nada a fazer
      const [cur] = await db
        .select({ u: customers.photoUrl, phone: customers.phone })
        .from(customers)
        .where(eq(customers.id, customerId))
        .limit(1);
      const curU = String((cur as any)?.u || '').trim();
      const isCdn = /whatsapp\.(net|com)/.test(curU) || curU.startsWith('data:');
      // [HEAD-GUARD] nao assume que URL nao-CDN nao-vazia e boa; valida objeto existente
      if (curU && !isCdn) {
        const { isPhotoStillAlive } = await import('./services/profile-pic.js');
        if (await isPhotoStillAlive(curU)) return;
      }

      // numero para consultar a foto: JID real (nao @lid) OU customers.phone
      const jidPhone = (realJid.split('@')[0] || '').replace(/\D/g, '');
      const dbPhone = String((cur as any)?.phone || '').replace(/\D/g, '');
      const numberForPic = (jidPhone && !realJid.endsWith('@lid') && jidPhone) || dbPhone || jidPhone;

      const picTarget = realJid && !realJid.endsWith('@lid')
        ? realJid
        : (numberForPic ? numberForPic + '@s.whatsapp.net' : (numberForPic || realJid));
      if (!picTarget) return;

      const cfg = { ...(o.cfg || {}) };
      if (o.instanceName) cfg.instanceName = o.instanceName;

      const { downloadViaEvolutionProxy, fetchProfilePicViaEvolution, uploadProfilePicToR2 } =
        await import('./services/profile-pic.js');

      let buf: Buffer | null = null;

      // 1) Padrao oficial: fetchProfilePictureUrl -> proxy autenticado -> bytes
      try {
        const url = await fetchProfilePictureUrlFromEvolution(picTarget, cfg);
        if (url) buf = await downloadViaEvolutionProxy(url);
      } catch { /* noop */ }

      // 2) fetchProfilePicFromServer (base64 direto) como fallback
      if (!buf || buf.length < 100) {
        try { buf = await fetchProfilePicViaEvolution(picTarget); } catch { /* noop */ }
      }

      if (!buf || buf.length < 100) {
        console.log('[ProfilePic] sem bytes para', numberForPic || realJid);
        return;
      }

      const r2Url = await uploadProfilePicToR2(buf, customerId, 'image/jpeg');
      if (!r2Url) {
        console.log('[ProfilePic] upload falhou — photoUrl NAO alterada para', customerId);
        return;                                        // não grava nada
      }

      await db.update(customers)
        .set({ photoUrl: r2Url, updatedAt: new Date() })
        .where(eq(customers.id, customerId));

      console.log('[ProfilePic] ✅ on-demand', customerId, r2Url);
    } catch {
      /* foto nao e critica */
    } finally {
      picInFlight.delete(customerId);
    }
  } catch {
    /* nunca propagar */
  }
}

async function processEvolutionWebhook(body: unknown) {
  try {
    console.log("4. [Evolution] 🚀 Iniciando processEvolutionWebhook");
    const db = await getDb();
    if (!db) {
      throw new Error("Database not available");
    }

    // Normalizar nome do evento
    let eventName = body?.event || body?.data?.event || "";
    if (!eventName && body?.key) eventName = "messages.upsert";
    else if (!eventName && body?.remoteJid) eventName = "messages.upsert";

    if (!eventName) return;

    const normalizedEvent = eventName.toLowerCase().replace(/[-.]/g, "_");

    // Evento de contatos — PROCESSAMENTO LEVE
    // [fix-flood] O sync de contatos do celular dispara MUITOS contacts.update (cada um
    // com ~9 contatos). O handler antigo resolvia LID via API (ate 10s cada), criava
    // clientes com numeros invalidos e baixava fotos em lote — saturando o pool de
    // conexoes e o event loop. Resultado: mensagens reais (messages_upsert) ficavam
    // presas atras da enxurrada e apareciam com grande atraso.
    // A foto de perfil ja e populada no fluxo messages_upsert (fromProfilePic/COALESCE),
    // entao aqui NAO resolvemos LID, NAO criamos clientes e NAO baixamos fotos.
    if (normalizedEvent.includes("contact") || normalizedEvent === "contacts_update") {
      const g = globalThis as any;
      const now = Date.now();
      // Throttle global: processar no maximo 1 sync a cada 15s (evita flood)
      if (g.__ffContactSyncAt && now - g.__ffContactSyncAt < 15000) {
        return;
      }
      g.__ffContactSyncAt = now;
      return;
    }

    if (false) {
      const contactsList = Array.isArray(body?.data) ? body.data : [body?.data || body];
      for (const contact of contactsList) {
        const remoteJid = contact?.remoteJid || body?.remoteJid || extractEvolutionRemoteJid(body);
        if (!remoteJid) continue;
        // Resolver LID (@lid) para o numero real do cliente via Evolution API (findContacts)
      // [fix28] Auto-heal (1x por boot): limpa photoUrl quebrada para o avatar vir do fromProfilePic (data URL)
      if (!(globalThis as any).__ffProfileHealed) {
        (globalThis as any).__ffProfileHealed = true;
        try {
          const dh = await getDb();
          if (dh) {
            await dh.update(customers).set({ photoUrl: null }).where(
              sql`${customers.photoUrl} IS NOT NULL AND trim(${customers.photoUrl}) = ''`
            );
            console.log('[ProfilePic] Auto-heal OK: photoUrls nao-data limpas (avatar passa a usar fromProfilePic)');
          }
        } catch (e) { console.log('[ProfilePic] Auto-heal falhou:', (e as Error).message); }
      }
      const cfg = await getEvolutionConfig();
        const realJid = await resolveLidToRealNumber(remoteJid, cfg);
        const fromNumber = normalizeInboundNumber(realJid);
        console.log('[ProfilePic] contact handler: remoteJid=' + remoteJid + ' realJid=' + realJid + ' fromNumber=' + (fromNumber||'NULL'));
        const pushName = contact?.profileName || contact?.name || contact?.pushName || body?.data?.profileName || body?.profileName || null;
        // [fix36] NUNCA pular silenciosamente: se o LID nao resolveu, ainda assim
        // tenta achar/criar o cliente pelo numero disponivel e salvar a foto.
        let c = null;
        if (fromNumber) {
          c = await findOrCreateCustomerByPhone(fromNumber, pushName);
        } else {
          // LID nao resolveu: tenta pelo numero bruto do LID (fallback) e loga
          const lidDigits = String(remoteJid).replace(/\D/g, '');
          console.log('[ProfilePic] LID nao resolveu para ' + remoteJid + ' — tentando fallback por ' + (lidDigits||'sem-numero'));
          if (lidDigits) {
            try { c = await findOrCreateCustomerByPhone(lidDigits, pushName); } catch(e) { console.log('[ProfilePic] fallback findOrCreate falhou: ' + (e as Error).message); }
          }
        }
        if (!c) { console.log('[ProfilePic] SEM cliente para ' + remoteJid + ' — foto nao salva'); }
                let picUrl = contact?.profilePicUrl || contact?.profilePicture || contact?.picture || null;
        // Padrao oficial Evolution: busca a URL da foto via fetchProfilePictureUrl
        if (!picUrl) {
          picUrl = await fetchProfilePictureUrlFromEvolution(remoteJid, cfg);
        }

        // [PROFILE-PIC] pipeline UNICO: nao ha mais fix39+fix38 concorrentes.
        // 1) baixa bytes (fetchProfilePicFromServer -> fallback URL via proxy)
        // 2) SO grava customers.photoUrl se houver URL R2 verificada (if(!r2Url) return).
        if (c?.id) {
          setImmediate(async () => {
            try {
              const { fetchProfilePicViaEvolution, uploadProfilePicToR2, downloadViaEvolutionProxy }
                = await import('./services/profile-pic.js');

              const db = await getDb();
              if (!db) return;

              let buf = await fetchProfilePicViaEvolution(remoteJid);

              if (!buf) {
                const url = picUrl || await fetchProfilePictureUrlFromEvolution(remoteJid, cfg);
                if (url) buf = await downloadViaEvolutionProxy(url);
              }

              if (!buf || buf.length < 100) {
                console.log('[ProfilePic] sem bytes para', fromNumber);
                return;
              }

              const r2Url = await uploadProfilePicToR2(buf, c.id, 'image/jpeg');
              if (!r2Url) {
                console.log('[ProfilePic] upload falhou — photoUrl NAO alterada para', c.id);
                return;                                    // não grava nada
              }

              await db.update(customers)
                .set({ photoUrl: r2Url, updatedAt: new Date() })
                .where(eq(customers.id, c.id));

              console.log('[ProfilePic] ✅ photoUrl salva', c.id, r2Url);
            } catch (e) {
              console.error('[ProfilePic] erro pipeline', (e as Error).message);
            }
          });
        }
      }
      return;
    }

    // Evento de mensagens
    if (normalizedEvent === "messages_upsert" || normalizedEvent === "messages.upsert" || normalizedEvent === "send_message" || normalizedEvent === "send.message") {
      try {
        const data = body?.data || body;
        const messageData = data?.message || data?.messages?.[0] || body || {};
        const key = data?.key || messageData?.key || {};
        const messageContent = messageData?.message || messageData;

        // [FIX] Detectar mensagem apagada (protocolMessage REVOKE) - nao criar mensagem vazia
        const protocolMsg = messageContent?.protocolMessage;
        const isRevoke = protocolMsg && (protocolMsg.type === 0 || protocolMsg.type === "REVOKE" || String(protocolMsg.type).toLowerCase() === "revoke");
        if (isRevoke) {
          const revokeKeyId = protocolMsg?.key?.id;
          console.log("[Evolution Webhook] Mensagem apagada detectada:", revokeKeyId);
          if (revokeKeyId) {
            try {
              const db = await getDb();
              if (db) {
                const { conversationMessages } = await import("../drizzle/schema");
                const { eq } = await import("drizzle-orm");
                const [target] = await db.select().from(conversationMessages).where(eq(conversationMessages.externalId, revokeKeyId)).limit(1);
                if (target) {
                  await db.delete(conversationMessages).where(eq(conversationMessages.id, target.id));
                  console.log("[Evolution Webhook] Mensagem apagada removida do DB:", target.id);
                  try {
                    const { sseManager } = await import("./_core/sse");
                    sseManager.emitToAll({ type: "message:deleted", data: { messageId: target.id }, timestamp: Date.now() });
                  } catch (e) { /* ignore */ }
                }
              }
            } catch (err) {
              console.error("[Evolution Webhook] Erro ao remover mensagem apagada:", err);
            }
          }
          return;
        }

        // [FIX] Ignorar mensagens com conteudo vazio (sem texto e sem midia)
        const hasText = !!(messageContent?.conversation || messageContent?.extendedTextMessage?.text);
        const hasMedia = !!(messageContent?.imageMessage || messageContent?.videoMessage || messageContent?.audioMessage || messageContent?.documentMessage || messageContent?.stickerMessage);
        if (!hasText && !hasMedia && !messageContent?.reactionMessage && !messageContent?.protocolMessage) {
          console.log("[Evolution Webhook] Mensagem vazia ignorada:", messageId);
          return;
        }

        // 🎯 Garantir messageId NUNCA nulo/undefined - fallback robusto
        let messageId = key?.id || data?.id || messageData?.id;
        if (!messageId) {
          messageId = `evo-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
          console.warn("[Evolution Webhook] ⚠️ Message ID missing, using generated fallback:", messageId);
        }
        const remoteJid = key?.remoteJid || data?.remoteJid || messageData?.remoteJid || body?.remoteJid || extractEvolutionRemoteJid(body);
        const pushName = data?.pushName || data?.senderName || messageData?.pushName || body?.pushName || body?.sender?.name || body?.sender?.pushName || body?.data?.sender?.name;
        const fromMe = (normalizedEvent === "send_message" || normalizedEvent === "send.message") ? true : (key?.fromMe ?? data?.fromMe ?? messageData?.fromMe ?? body?.fromMe);
        const messageTimestamp = data?.messageTimestamp || messageData?.timestamp || messageContent?.timestamp || Math.floor(Date.now() / 1000);
        const rawMessageType = data?.messageType || null; // PRIORITY: Evolution API message type

        // [fix-old-msgs] Ignorar mensagens com mais de 24h para evitar enxurrada
        // de histórico antigo que a Evolution pode reenviar (reconexão, re-sync, etc.)
        const nowSec = Math.floor(Date.now() / 1000);
        const MAX_AGE_SECONDS = 24 * 60 * 60; // 24 horas
        const msgAgeSec = nowSec - Number(messageTimestamp || nowSec);
        if (msgAgeSec > MAX_AGE_SECONDS) {
          console.log(`[Evolution Webhook] ⏭️ Mensagem antiga ignorada (${Math.round(msgAgeSec/60)} min): ${messageId}`);
          return;
        }

        // Se não tem remoteJid, não dá pra processar
        if (!remoteJid) {
          console.log("[Evolution Webhook] Missing remoteJid, skipping");
          return;
        }

        const fromNumber = normalizeInboundNumber(remoteJid);
        if (!fromNumber) return;

        // Determinar tipo e conteúdo da mensagem (rápido, sem download)
        // 🎯 contextInfo deve vir de data.message.contextInfo (Evolution API docs) ou data.contextInfo (fallback)
                const contextInfoForParse = data?.message?.contextInfo || data?.contextInfo || null;

                const parsed = parseEvolutionMessageContent(messageContent, rawMessageType, contextInfoForParse);
                let messageType = parsed.type as any;
                let reactionTargetId = parsed.reactionTargetId || null;
                let reactionEmoji = parsed.reactionEmoji || null;
                let messageText = parsed.text;
                const caption = parsed.caption;
                let mediaUrl = parsed.mediaUrl; // DECLARAR ANTES DO STORY REPLY
                let storyOverrideType: string | null = null;
                let storyOverrideMime: string | null = null;
                let storyOverrideUrl: string | null = null;
                // [fix70] REAÇÃO: NUNCA cria conversa/cliente — aplica na mensagem original e retorna
                let _react70 = false;
                try {
                  const _rt70 = String(typeof messageType !== 'undefined' && messageType ? messageType : '').toLowerCase();
                  if (['reaction','reaction_message','reactionmessage'].includes(_rt70)) {
                    _react70 = true;
                    const _reEmoji = (typeof reactionEmoji !== 'undefined' && reactionEmoji) || (typeof messageText !== 'undefined' ? messageText : '') || '';
                    const _reTarget = (typeof reactionTargetId !== 'undefined' && reactionTargetId) || (typeof reactionMessageId !== 'undefined' ? reactionMessageId : '') || null;
                    const _db70 = (typeof db !== 'undefined' && db) || null;
                    try {
                      if (_db70 && _reTarget && _reEmoji) {
                        const [_tgt70] = await _db70.select({ id: conversationMessages.id }).from(conversationMessages).where(eq(conversationMessages.externalId, _reTarget)).limit(1);
                        if (_tgt70) {
                          await _db70.update(conversationMessages).set({ reaction: _reEmoji }).where(eq(conversationMessages.id, _tgt70.id));
                          console.log('[fix70] Reação aplicada à mensagem ' + _tgt70.id + ' = ' + _reEmoji);
                          try { sseManager.emitToAll({ type: 'message:reaction', data: { messageId: _tgt70.id, reaction: _reEmoji }, timestamp: Date.now() }); } catch (e) { }
                        } else console.warn('[fix70] Alvo da reação não encontrado, ignorada (sem criar conversa): ' + _reTarget);
                      } else console.warn('[fix70] Reação sem alvo/emoji/db, ignorada (sem criar conversa)');
                    } catch (e) { console.error('[fix70] Erro ao aplicar reação:', e); }
                  }
                } catch (_reErr70) { console.error('[fix70] Erro ao processar reação:', _reErr70); }
                if (_react70) return;

                // Detectar mensagens enviadas pelo celular (fromMe === true) - DEVE VIR ANTES DO STORY REPLY
                const isSentByMe = fromMe === true || fromMe === "true" || fromMe === 1;

                // [OPT-OUT] Detectar resposta "SAIR" para remover de listas de broadcast
                if (!isSentByMe) {
                  const optOutKeywords = ["sair", "stop", "cancelar", "remover", "descadastrar", "unsubscribe"];
                  const msgText = (messageText || "").trim().toLowerCase();
                  if (optOutKeywords.includes(msgText)) {
                    console.log("[Evolution Webhook] 🚪 Opt-out detectado de:", fromNumber);
                    try {
                      const db = await getDb();
                      if (db) {
                        const { broadcastListMembers, customers } = await import("../drizzle/schema");
                        const { eq, inArray } = await import("drizzle-orm");
                        // Encontrar o cliente pelo telefone
                        const [customer] = await db.select({ id: customers.id }).from(customers).where(eq(customers.phone, fromNumber)).limit(1);
                        if (customer) {
                          // Remover de todas as listas de broadcast
                          await db.delete(broadcastListMembers).where(eq(broadcastListMembers.customerId, customer.id));
                          console.log("[Evolution Webhook] ✅ Cliente", customer.id, "removido de todas as listas de broadcast");
                          // Enviar confirmação
                          try {
                            const { sendWhatsAppMessage } = await import("./messaging");
                            await sendWhatsAppMessage({
                              to: fromNumber,
                              message: "Você foi removido de nossa lista de transmissão. Para voltar a receber mensagens, entre em contato conosco.",
                              instanceName: ((body as any)?.instance) || ((body as any)?.data?.instance) || undefined,
                            });
                          } catch (sendErr) {
                            console.error("[Evolution Webhook] Erro ao enviar confirmação de opt-out:", sendErr);
                          }
                        }
                      }
                    } catch (optErr) {
                      console.error("[Evolution Webhook] Erro no opt-out:", optErr);
                    }
                    return; // Não processar como mensagem normal
                  }
                }

                if (!isSentByMe) {
                  console.log("[Evolution Webhook] Received inbound message from:", fromNumber, "type:", messageType);
                }

                // 🎯 STORY REPLY DETECTION - Verificar contextInfo.remoteJid === 'status@broadcast' + quotedMessage
                                                        // A Evolution API envia story replies COM contextInfo (não @lid no remoteJid principal)
                                                        const contextInfo = data?.contextInfo || data?.message?.contextInfo || {};
                                                        const isStoryReply = contextInfo.remoteJid === 'status@broadcast' && 
                                                          (contextInfo.quotedMessage?.imageMessage || contextInfo.quotedMessage?.videoMessage);
      
                                                        if (isStoryReply) {
                                                          console.log("[Evolution Webhook] 📖 Story reply detected:", { messageId, stanzaId: contextInfo.stanzaId });
                                                          
                                                          try {
                                                            const { downloadStoryMedia } = await import("./services/evolution-download");
                                                            const { uploadToR2 } = await import("./r2-client");
                                                            
                                                            // Consolidar mediaKey, directPath e participant para a função
                                                            const quotedImage = contextInfo.quotedMessage?.imageMessage;
                                                            const storyContext = {
                                                              stanzaId: contextInfo.stanzaId || messageId,
                                                              participant: contextInfo.participant || data?.key?.participant || data?.participant || '',
                                                              mediaKey: quotedImage?.mediaKey || contextInfo.quotedMessage?.videoMessage?.mediaKey || null,
                                                              directPath: quotedImage?.directPath || contextInfo.quotedMessage?.videoMessage?.directPath || null,
                                                              quotedMessage: contextInfo.quotedMessage || null,
                                                            };
                                                            
                                                            const originalStoryId = storyContext.stanzaId;
                                                            const isImage = !!quotedImage;
                                                            storyOverrideMime = isImage ? 'image/jpeg' : 'video/mp4';
                                                            const ext = isImage ? 'jpg' : 'mp4';
                                                            
                                                            const mediaBuffer = await downloadStoryMedia(storyContext, messageId, data.instance || 'Meu');

                                                                                                                        if (mediaBuffer) {
                                                                                                                          const fileName = `story-${originalStoryId}-${Date.now()}.${ext}`;
                                                                                                                          const uploadResult = await uploadToR2(mediaBuffer.buffer, fileName, mediaBuffer.mimetype);
                                                                                                                          storyOverrideUrl = uploadResult.url;
                                                                                                                          storyOverrideType = isImage ? 'image' : 'video';
                                                                                                                          console.log("[Evolution Webhook] ✅ Story media uploaded:", { 
                                                                                                                            url: mediaUrl?.substring(0, 80), 
                                                                                                                            size: mediaBuffer.buffer.length,
                                                                                                                            mime: mediaBuffer.mimetype,
                                                                                                                            isThumbnail: mediaBuffer.isThumbnail
                                                                                                                          });
                                                              
                                                              // Salvar no cache para futuras replies
                                                              try {
                                                                await db.insert(storyCache).values({
                                                                  storyId: originalStoryId,
                                                                  remoteJid: remoteJid || '',
                                                                  fromNumber,
                                                                  mediaUrl: storyOverrideUrl,
                                                                  rawUrl: storyOverrideUrl,
                                                                  mediaType: messageType,
                                                                  caption: messageText || null,
                                                                  messageTimestamp: Math.floor(messageTimestamp),
                                                                });
                                                                console.log("[Evolution Webhook] ✅ Story cached for future replies:", originalStoryId);
                                                              } catch (cacheErr) {
                                                                console.error("[Evolution Webhook] ❌ Failed to cache story:", cacheErr);
                                                              }
                                                            } else {
                                                              console.log("[Evolution Webhook] ⚠️ Story download failed, checking cache...");
                                                              
                                                              // Último recurso: buscar no cache (janela de 5 minutos)
                                                              const storyCacheWindowStart = Math.floor(messageTimestamp) - 300;
                                                              const cachedStory = await db
                                                                .select()
                                                                .from(storyCache)
                                                                .where(
                                                                  and(
                                                                    eq(storyCache.remoteJid, remoteJid || ""),
                                                                    sql`${storyCache.messageTimestamp} >= ${storyCacheWindowStart}`
                                                                  )
                                                                )
                                                                .orderBy(desc(storyCache.messageTimestamp))
                                                                .limit(1);
                                                              
                                                              if (cachedStory?.[0]) {
                                                                console.log("[Evolution Webhook] ✅ Story resolved from cache:", cachedStory[0].storyId);
                                                                storyOverrideUrl = cachedStory[0].mediaUrl;
                                                                storyOverrideType = cachedStory[0].mediaType as any;
                                                                if (messageType === 'text' || messageType === 'unknown') {
                                                                  messageType = 'image';
                                                                }
                                                                if (messageText) {
                                                                  messageText = `📸 Respondeu ao seu story:\n${messageText}`;
                                                                }
                                                              } else {
                                                                console.log("[Evolution Webhook] ⚠️ No cached story found, saving text only");
                                                                messageType = 'text';
                                                                if (messageText) {
                                                                  messageText = `📸 Respondeu ao seu story:\n${messageText}`;
                                                                }
                                                              }
                                                            }
                                                          } catch (storyErr) {
                                                            console.error("[Evolution Webhook] ❌ Story processing error:", storyErr);
                                                          }
                                                        }
        const mimeType = parsed.mimeType;
        
                // 🎯 DOWNLOAD DE MÍDIA DO WHATSAPP CDN (COM VALIDAÇÃO ROBUSTA)
                // Trigger download quando: precisa download E não tem mediaUrl E (tem rawUrl OU tem mediaKey/directPath)
                const shouldDownloadMedia = parsed.needsDownload && !mediaUrl && (parsed.rawUrl || parsed.mediaKey || parsed.directPath);
                if (shouldDownloadMedia) {
                  try {
                    const { downloadWhatsAppMediaFromEvolution, downloadGenericMedia, isWhatsAppCdnUrl } = await import("./services/evolution-download");
                    const { uploadToR2 } = await import("./r2-client");
              
                    // Se não tem rawUrl mas tem mediaKey/directPath, usar messageKey para download
                    const downloadUrl = parsed.rawUrl || "";
                    const isWhatsAppCdn = downloadUrl ? isWhatsAppCdnUrl(downloadUrl) : false;
                    // 🔧 FIX LID: caminhos internos da Evolution (evolution-api/... ou relativo) tambem
                    // devem ser baixados via getBase64FromMediaMessage — a Evolution resolve o proprio
                    // caminho local e usa mediaKey para descriptografar. Plain fetch so funciona p/ HTTP absoluto.
                    const isInternalEvolutionPath = !isWhatsAppCdn && downloadUrl && (
                      downloadUrl.startsWith("evolution-api/") ||
                      !/^https?:///i.test(downloadUrl)
                    );
                    let mediaBuffer: Buffer | null = null;
                    let detectedMime = parsed.mimeType || "image/jpeg";

                    // [PERF] Timeout de 5s para download de mídia (evita bloquear webhook)
                    const downloadWithTimeout = async <T,>(promise: Promise<T>, ms = 5000): Promise<T | null> => {
                      return Promise.race([
                        promise,
                        new Promise<null>((_, reject) => setTimeout(() => reject(new Error("Download timeout")), ms))
                      ]).catch(() => null);
                    };

                    if (isWhatsAppCdn || isInternalEvolutionPath || parsed.mediaKey || parsed.directPath) {
                      // Use Evolution API proxy for WhatsApp CDN URLs ou mediaKey/directPath
                      mediaBuffer = await downloadWithTimeout(
                        downloadWhatsAppMediaFromEvolution({
                          url: downloadUrl,
                          messageKey: { id: messageId, remoteJid, fromMe: false },
                          ...(parsed.mediaKey && { mediaKey: String(parsed.mediaKey) }),
                          ...(parsed.directPath && { directPath: String(parsed.directPath) }),
                          instanceName: ((body as any)?.instance) || ((body as any)?.data?.instance) || undefined,
                        }),
                        5000
                      );
                    } else if (downloadUrl) {
                      // Standard download for other URLs (Instagram, etc.) - com validação completa
                      const { downloadWithValidation } = await import("./services/media-validator");
                      const validated = await downloadWithTimeout(
                        downloadWithValidation(downloadUrl, { 
                          expectedMimeType: parsed.mimeType || undefined,
                          maxRetries: 3,
                        }),
                        5000
                      );
                      if (validated) {
                        mediaBuffer = validated.buffer;
                        detectedMime = validated.mimeType;
                      }
                    }
              
                    if (mediaBuffer) {
                      const fileName = parsed.fileName || (downloadUrl ? downloadUrl.split("/").pop() : "whatsapp-media") || "whatsapp-media";
                      const uploadResult = await uploadToR2(mediaBuffer, fileName, detectedMime);
                      mediaUrl = cleanR2Url(uploadResult.url);
                      console.log("[Evolution] ✅ Mídia validada e upada para R2:", { url: mediaUrl, etag: uploadResult.etag, size: uploadResult.size });
                    }
                  } catch (downloadErr) {
                    console.error("[Evolution] ❌ Falha no download/upload validado:", downloadErr);
                  }
                }

                // (Bloco "Story reply fallback" removido — agora consolidado no bloco
                // principal isStoryReply acima que usa downloadStoryMedia)
        const mediaKey = parsed.mediaKey;
        const directPath = parsed.directPath;
        const imageBase64 = parsed.base64;

        if (isSentByMe) {
          console.log("[Evolution Webhook] Detected fromMe message, enqueuing:", messageId, "to:", fromNumber);

          // ============================================================
          // 🎯 PROBLEMA 2 FIX: Para mensagens fromMe, baixar a mídia ANTES
          // de enfileirar. Sem URL (comum para fromMe), a Evolution expõe
          // mediaKey + directPath que permitem download autenticado.
          // ============================================================
          let fromMeMediaUrl = mediaUrl || null;
          let isThumbnail = false;
          
          // [PERF] Helper de timeout para downloads
          const downloadWithTimeout = async <T,>(promise: Promise<T>, ms = 5000): Promise<T | null> => {
            return Promise.race([
              promise,
              new Promise<null>((_, reject) => setTimeout(() => reject(new Error("Download timeout")), ms))
            ]).catch(() => null);
          };
          
          // Tentar baixar mídia para mensagens fromMe (outbound)
          if (
            !fromMeMediaUrl &&
            (messageType === 'image' || messageType === 'video' || messageType === 'audio' || messageType === 'document') &&
            (mediaKey || directPath || rawUrl || quotedMessage)
          ) {
            try {
              console.log("[Evolution Webhook] fromMe media missing URL, attempting download via multiple strategies");
              
              // ESTRATÉGIA 1: downloadWhatsAppMediaFromEvolution com mediaKey/directPath
              const { downloadWhatsAppMediaFromEvolution } = await import("./services/evolution-download");
              const { uploadToR2 } = await import("./r2-client");
              
              let mediaBuffer: Buffer | null = null;
              let detectedMime = parsed.mimeType || 'application/octet-stream';
              
              mediaBuffer = await downloadWithTimeout(
                downloadWhatsAppMediaFromEvolution({
                  url: rawUrl || "",
                  messageKey: { id: messageId, remoteJid, fromMe: true },
                  ...(mediaKey && { mediaKey: String(mediaKey) }),
                  ...(directPath && { directPath: String(directPath) }),
                  instanceName: ((body as any)?.instance) || ((body as any)?.data?.instance) || undefined,
                }),
                5000
              );
              
              // ESTRATÉGIA 2: Se não funcionou, tentar downloadStoryMedia (para stories enviados por nós)
              if (!mediaBuffer && quotedMessage) {
                console.log("[Evolution Webhook] 🔄 Tentando downloadStoryMedia para fromMe");
                const { downloadStoryMedia } = await import("./services/evolution-download");
                
                const contextInfo = data?.contextInfo || data?.message?.contextInfo || {};
                const result = await downloadWithTimeout(
                  downloadStoryMedia({
                    stanzaId: contextInfo.stanzaId || messageId,
                    participant: contextInfo.participant || data?.key?.participant || '',
                    quotedMessage: quotedMessage,
                  }, messageId, data.instance || 'Meu'),
                5000
                );
                
                if (result) {
                  mediaBuffer = result.buffer;
                  detectedMime = result.mimetype;
                  isThumbnail = result.isThumbnail || false;
                }
              }
              
              // ESTRATÉGIA 3: thumbnail fallback
              if (!mediaBuffer && quotedMessage) {
                const quotedAny = quotedMessage as any;
                const thumbnail = quotedAny?.imageMessage?.jpegThumbnail || quotedAny?.videoMessage?.jpegThumbnail;
                if (thumbnail) {
                  mediaBuffer = Buffer.from(thumbnail, 'base64');
                  detectedMime = 'image/jpeg';
                  isThumbnail = true;
                  console.log("[Evolution Webhook] 📎 Usando thumbnail fallback para fromMe");
                }
              }

              if (mediaBuffer && mediaBuffer.length > 0) {
                const extMap: Record<string, string> = {
                  image: 'jpg', video: 'mp4', audio: 'ogg', document: 'pdf'
                };
                const ext = parsed.fileName?.split('.').pop() || extMap[messageType] || 'bin';
                const fromMeFileName = parsed.fileName || `sent-${messageId}.${ext}`;
                const fromMeMime = detectedMime;

                const uploadResult = await uploadToR2(mediaBuffer, fromMeFileName, fromMeMime);
                fromMeMediaUrl = cleanR2Url(uploadResult.url);
                console.log("[Evolution Webhook] ✅ fromMe media uploaded to R2:", {
                  url: fromMeMediaUrl,
                  etag: uploadResult.etag,
                  size: uploadResult.size,
                  isThumbnail
                });
              } else {
                console.log("[Evolution Webhook] ⚠️ fromMe download returned empty buffer");
              }
            } catch (err) {
              console.error("[Evolution Webhook] ❌ fromMe media download failed:", (err as Error).message);
            }
          }

          // 🎯 Cachear stories enviadas para que respostas futuras (story replies) possam
          // recuperar a mídia original. A Evolution NÃO envia o contextInfo/quotedMessage
          // nas replies de story, então precisamos do cache.
          const isMediaType = messageType === "image" || messageType === "video";
          const isStoryCandidate = isMediaType && fromMeMediaUrl && fromMeMediaUrl.length > 0;
          if (isStoryCandidate) {
            try {
              await db.insert(storyCache).values({
                storyId: messageId,
                remoteJid: remoteJid || "",
                fromNumber,
                mediaUrl: fromMeMediaUrl,
                rawUrl: fromMeMediaUrl,
                mediaType: messageType === "video" ? "video" : "image",
                caption: caption || messageText || null,
                messageTimestamp: Math.floor(messageTimestamp),
              });
              console.log("[Evolution] ✅ Story cached on send for future replies:", messageId);
            } catch (cacheErr) {
              console.error("[Evolution] ❌ Failed to cache story on send:", cacheErr);
            }
          }

          // Guarda: nao espelhar no chat a mensagem de encerramento / pesquisa de satisfacao
          const _closeNorm = String(messageText || caption || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
          if (_closeNorm.indexOf("aperfeic") >= 0 && _closeNorm.indexOf("atendimento") >= 0) {
            console.log("[Evolution Webhook] Ignorando mensagem de encerramento/pesquisa (nao exibir no chat)");
            return;
          }
          // Se for mensagem enviada pelo agente via celular, enfileirar para processamento assíncrono
          try {
            const instanceName = ((body as any)?.instance) || ((body as any)?.data?.instance) || null;
            enqueueMobileSyncJob({
              remoteJid: remoteJid,
              messageId: messageId,
              messageText: messageText,
              caption: caption,
              messageType: messageType,
              mediaUrl: fromMeMediaUrl,
              mimeType: mimeType,
              messageTimestamp: messageTimestamp,
              fileName: parsed.fileName || null,
              fromMe: true,
              instanceName,
              mediaKey: parsed.mediaKey || null,
              directPath: parsed.directPath || null,
            });
          } catch (e) {
            // Erro ao enfileirar (raro), ignora silenciosamente
          }
          // 🎯 Salvar mensagem outbound na conversa (mensagens enviadas do celular)
          try {
            // ✅ Proteção idempotente: skip se já existe
            const existingOutbound = await db.query.conversationMessages.findFirst({
              where: (cm, { eq }) => eq(cm.externalId, messageId),
            });
            if (existingOutbound) {
              console.log("[Evolution Webhook] ✅ Outbound already exists in conversation_messages, skipping:", messageId);
            } else {
              const instanceName = ((body as any)?.instance) || ((body as any)?.data?.instance) || null;
              await ingestOutboundConversationMessage({
                provider: "whatsapp",
                toNumber: fromNumber,
                fromUserId: 1,
                messageType: messageType as any,
                messageText: messageText || null,
                caption: caption || null,
                mediaUrl: fromMeMediaUrl || mediaUrl || null,
                mediaId: parsed.mediaId || null,
                mimeType: mimeType || null,
                fileName: parsed.fileName || null,
                fileSize: parsed.fileSize || null,
                externalId: messageId,
                instanceName, // [FIX] Roteamento por instância
                createdAt: new Date(messageTimestamp * 1000),
              });
              console.log("[Evolution Webhook] ✅ Outbound message ingested:", messageId);
            }
          } catch (outboundErr) {
            console.error("[Evolution Webhook] ❌ Failed to ingest outbound:", outboundErr);
          }
          return;
        }

        // ==============================================
        // 🎯 FILTRO DE TIPO - Processar APENAS mensagens notify
        // ==============================================
        // Evolution pode enviar tipos: "notify" (mensagem nova), "append" (mídia de uma mensagem existente), "ephemeral" (temporária)
        // Só queremos processar mensagens novas (notify)
        const messageContext = data?.messageContext || data?.context || {};
        const messageStatus = messageContext?.status || data?.status || "notify";

        console.log("[Evolution Webhook] 📊 Message status check:", {
          messageStatus,
          messageType,
          fromNumber,
          fromMe: isSentByMe,
        });

        console.log("6. [Evolution] 📊 Message status check:", { messageStatus, messageType, fromNumber });

        // Removido filtro por messageStatus - processar todas as mensagens
        console.log("[Evolution Webhook] ✅ Message approved, proceeding to ingest");
        console.log("7. [Evolution] ✅ Processando mensagem (sem filtro de status)");

        // ==============================================
        // 🎯 IDEMPOTÊNCIA - UPSERT com ID único
        // ==============================================
        // Verificar se já existe (mais seguro que simples insert)
        
          // 🎯 REAÇÃO: atualizar a mensagem original em vez de criar mensagem "[Reacao]"
          if (messageType === "reaction" && reactionTargetId && reactionEmoji) {
            try {
              const target = await db.query.conversationMessages.findFirst({
                where: (cm, { eq }) => eq(cm.externalId, reactionTargetId),
              });
              if (target) {
                await db.update(conversationMessages).set({ reaction: reactionEmoji }).where(eq(conversationMessages.id, target.id));
                console.log("[Webhook] ✅ Reação " + reactionEmoji + " aplicada à mensagem " + reactionTargetId);
              } else {
                console.log("[Webhook] ⚠️ Mensagem original " + reactionTargetId + " não encontrada para reação");
              }
            } catch (reactionErr) {
              console.error("[Webhook] Erro ao aplicar reação:", reactionErr);
            }
            // UPDATE_REACTION
            return;
          }

          const existing = await getReceivedMessageByExternalId(messageId, "whatsapp");

        // Buscar foto de perfil do cliente (Evolution API, com cache)
        let profilePic: string | null = null;
        try {
          profilePic = await resolveProfilePic("whatsapp", fromNumber);
        } catch (picErr) {
          console.warn("[Evolution Webhook] Could not resolve profile pic:", (picErr as Error).message);
        }

        // Dados comuns
        const messageValues = {
          provider: "whatsapp" as const,
          externalId: messageId,
          remoteJid: remoteJid || null,
          fromNumber,
          fromName: pushName || null,
          fromProfilePic: profilePic,
          messageType: messageType as any,
          messageText,
          mediaUrl: mediaUrl || null,
          mimeType: mimeType || null,
          caption,
          latitude: null,
          longitude: null,
          timestamp: messageTimestamp,
          rawPayload: JSON.stringify({ ...body, mediaDownloaded: !!mediaUrl }),
          processed: 1,
          processedAt: new Date(),
          customerId: existing?.customerId || null, // Manter customerId se já existir
        };

        if (existing) {
          // Atualizar apenas campos que podem mudar (nome, foto, etc.)
          await db
            .update(receivedMessages)
            .set({
              fromName: pushName || null,
              fromProfilePic: profilePic || existing.fromProfilePic,
              messageText: messageText || existing.messageText,
              mediaUrl: mediaUrl || existing.mediaUrl,
              mimeType: storyOverrideMime || mimeType || existing.mimeType,
              caption: caption || existing.caption,
            })
            .where(eq(receivedMessages.id, existing.id));
          console.log(`[Evolution Webhook] Updated existing message ${messageId}`);
        } else {
          // Inserir novo
          await db.insert(receivedMessages).values(messageValues);
          console.log(`[Evolution Webhook] Inserted new message ${messageId}`);
        }

        // Check survey response
        const isPossibleSurveyResponse = messageType === "text" && messageText && /^\s*[1-5]\s*$/.test(messageText.trim());
        // [FIX] Regra 2: Opt-out 'SAIR' - remove de todas as listas de transmissao e responde confirmando
        const isOptOut = messageType === "text" && messageText && messageText.trim().toUpperCase() === "SAIR";
        if (isOptOut && !isSentByMe) {
          try {
            const optCustomer = await db.select({ id: customers.id })
              .from(customers)
              .where(eq(customers.phone, fromNumber))
              .limit(1);
            if (optCustomer && optCustomer[0]) {
              await db.delete(broadcastListMembers).where(eq(broadcastListMembers.customerId, optCustomer[0].id));
              console.log('[OptOut] Cliente ' + fromNumber + ' removido de todas as listas de transmissao');
            }
            let evoUrl = process.env.EVOLUTION_API_URL || 'https://evolution-api-production-ffea.up.railway.app';
            let evoKey = process.env.EVOLUTION_API_KEY || '7296ECE8D5DB-401B-8C39-2147777EA59B';
            let evoInstance = process.env.EVOLUTION_INSTANCE_NAME || 'Meu';
            try {
              const cfg = await getEvolutionConfig();
              if (cfg && cfg.apiUrl && cfg.instanceName) {
                evoUrl = cfg.apiUrl;
                evoInstance = cfg.instanceName;
                if ((cfg as any).apiKey) evoKey = (cfg as any).apiKey;
              }
            } catch (cfgErr) {}
            await fetch(evoUrl + '/message/sendText/' + evoInstance, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', apikey: evoKey },
              body: JSON.stringify({ number: fromNumber, text: 'Você foi removido da lista de transmissão. Se quiser voltar a receber, é só nos chamar. 😊' }),
            });
          } catch (optErr) {
            console.error('[OptOut] Erro ao processar SAIR:', optErr);
          }
        }

        if (!isPossibleSurveyResponse) {
          // Extrair dados da mensagem citada (reply)
          // 🔍 DEBUG: dump da estrutura do payload para encontrar contextInfo
          const _msgContent = messageContent || data?.message || {};
          console.log("[DEBUG-REPLY] data keys:", Object.keys(data || {}));
          console.log("[DEBUG-REPLY] data.message keys:", data?.message ? Object.keys(data.message) : 'no data.message');
          console.log("[DEBUG-REPLY] messageContent keys:", Object.keys(_msgContent));
          if (_msgContent?.extendedTextMessage) console.log("[DEBUG-REPLY] extendedTextMessage keys:", Object.keys(_msgContent.extendedTextMessage));
          if (_msgContent?.extendedTextMessage?.contextInfo) console.log("[DEBUG-REPLY] contextInfo found in extendedTextMessage:", JSON.stringify(_msgContent.extendedTextMessage.contextInfo));
          if (_msgContent?.imageMessage?.contextInfo) console.log("[DEBUG-REPLY] contextInfo found in imageMessage");
          if (_msgContent?.videoMessage?.contextInfo) console.log("[DEBUG-REPLY] contextInfo found in videoMessage");
          if (_msgContent?.contextInfo) console.log("[DEBUG-REPLY] contextInfo found directly:", JSON.stringify(_msgContent.contextInfo));
          const _replyCtx = _msgContent?.contextInfo || _msgContent?.extendedTextMessage?.contextInfo || _msgContent?.imageMessage?.contextInfo || _msgContent?.videoMessage?.contextInfo || data?.contextInfo || data?.message?.contextInfo || data?.message?.extendedTextMessage?.contextInfo || data?.message?.imageMessage?.contextInfo || data?.message?.videoMessage?.contextInfo || null;
          console.log("[DEBUG-REPLY] _replyCtx found:", !!_replyCtx);
          if (_replyCtx) console.log("[DEBUG-REPLY] _replyCtx keys:", Object.keys(_replyCtx));
          console.log("[DEBUG-REPLY] _replyCtx.stanzaId:", _replyCtx?.stanzaId || 'null');
          console.log("[DEBUG-REPLY] _replyCtx.quotedMessage:", _replyCtx?.quotedMessage ? Object.keys(_replyCtx.quotedMessage) : 'null');
          // Also check messageContent directly
          console.log("[DEBUG-REPLY] messageContent JSON (first 500):", JSON.stringify(messageContent).substring(0, 500));
          const _replyToExternalId = _replyCtx?.stanzaId || null;
          let _replyToContent: string | null = null;
          if (_replyCtx?.quotedMessage) {
            const qm = _replyCtx.quotedMessage;
            _replyToContent = qm.conversation || qm.extendedTextMessage?.text || qm.imageMessage?.caption || qm.videoMessage?.caption || "";
          }
          console.log("8. [Evolution] 🎯 Chamando ingestInboundConversationMessage para", { fromNumber, messageType, hasReply: !!_replyToExternalId });
          // [fix-sse] captura o retorno para saber conversa e responsavel
          const _ingestRes: any = await ingestInboundConversationMessage({
            provider: "whatsapp",
            instanceName: ((body as any)?.instance) || ((body as any)?.data?.instance) || null,
            fromNumber,
            fromName: pushName || null,
            messageType: storyOverrideType || messageType,
            messageText,
            caption,
            mediaUrl: storyOverrideUrl || mediaUrl || null,
            mediaId: parsed.mediaId || null,
            mimeType: storyOverrideMime || mimeType,
            fileName: parsed.fileName,
            fileSize: parsed.fileSize,
            externalId: messageId,
            // Reply/Quoted fields
            replyToExternalId: parsed.replyToExternalId,
            replyToContent: parsed.replyToContent,
          });
          console.log("9. [Evolution] ✅ ingestInboundConversationMessage concluído");

          // [fix-sse] emit inbound: entrega em tempo real ao operador responsavel
          try {
            const _convId = Number(_ingestRes?.conversationId || _ingestRes?.id || 0);
            const _assigned = _ingestRes?.assignedUserId ? Number(_ingestRes.assignedUserId) : null;
            const _payload = {
              conversationId: _convId || null,
              messageId: _ingestRes?.messageDbId || null,
              content: (messageText || caption || "").slice(0, 200),
              senderType: "customer",
              customerName: pushName || null,
              customerPhone: fromNumber,
              assignedTo: _assigned,
              createdAt: new Date().toISOString(),
            };
            if (_assigned && Number.isFinite(_assigned) && _assigned > 0) {
              sseManager.emitToUser(String(_assigned), { type: EVENTS.MESSAGE_NEW, data: _payload, timestamp: Date.now() });
              sseManager.emitToUser(String(_assigned), { type: EVENTS.CONVERSATION_UPDATE, data: _payload, timestamp: Date.now() });
              console.log("[fix-sse] SSE -> usuario", _assigned, "| conversa", _convId);
            } else {
              // sem responsavel: todos os operadores conectados recebem
              sseManager.emitToAll({ type: EVENTS.MESSAGE_NEW, data: _payload, timestamp: Date.now() });
              sseManager.emitToAll({ type: EVENTS.CONVERSATION_UPDATE, data: _payload, timestamp: Date.now() });
              console.log("[fix-sse] SSE -> TODOS (sem responsavel) | conversa", _convId);
            }
          } catch (_sseErr: any) {
            console.error("[fix-sse] falha ao emitir SSE:", _sseErr?.message || _sseErr);
          }

          // [PROFILE-PIC-ON-DEMAND] após garantir o customer: busca foto sob demanda
          // no messages.upsert (não depende de contacts.update). Fire-and-forget.
          try {
            const _custId = Number((_ingestRes as any)?.customerId || 0);
            if (_custId > 0) {
              const _cfg = await getEvolutionConfig();
              const _rawJid = key?.remoteJidAlt || key?.remoteJid || remoteJid || null;
              const _inst = ((body as any)?.instance) || ((body as any)?.data?.instance) || null;
              setImmediate(() => { void maybeFetchProfilePicOnDemand({ customerId: _custId, remoteJid: _rawJid, cfg: _cfg, instanceName: _inst }); });
            }
          } catch { /* noop */ }
        } else {
          console.log("[Evolution] Pulando ingest (survey response)");
        }
      } catch (msgError) {
        console.error("[Evolution Webhook] ❌ Error in message processing:", msgError);
        console.error("[Evolution Webhook] Stack:", msgError instanceof Error ? msgError.stack : "N/A");
      }
      return;
    }

    // Eventos de presença - não precisamos processar
    if (
      normalizedEvent.includes("presence") ||
      normalizedEvent === "status_update"
    ) {
      console.log(
        "[Evolution Webhook] Presence event ignored:",
        normalizedEvent
      );
      return;
    }

    // Messages update - status updates like READ, DELIVERY_ACK - ignore
    if (
      normalizedEvent === "messages_update" ||
      normalizedEvent === "messages.update"
    ) {
      // Story reply detection for messages.update events
      const msgUpdateCtx = body?.data?.contextInfo || body?.contextInfo || {};
      const isStoryReplyUpdate = msgUpdateCtx.remoteJid === "status@broadcast" &&
        (msgUpdateCtx.quotedMessage?.imageMessage || msgUpdateCtx.quotedMessage?.videoMessage);
      if (isStoryReplyUpdate) {
        console.log("[Evolution Webhook] 📖 Story reply detected in messages.update");
        // Continuar processamento normal (não ignorar)
      } else {
        // 🎯 Detectar mensagens fromMe (enviadas do celular) e buscar conteúdo completo
        const updateFromMe = body?.data?.fromMe === true || body?.data?.fromMe === "true" || body?.data?.fromMe === 1;
        const updateStatus = body?.data?.status || body?.status;
        const updateKeyId = body?.data?.keyId || body?.data?.key?.id;
        
        if (updateFromMe && updateKeyId && (updateStatus === "DELIVERY_ACK" || updateStatus === 3 || updateStatus === "READ" || updateStatus === 4)) {
          console.log("[Evolution Webhook] 📤 fromMe message detected in messages.update, key:", updateKeyId, "status:", updateStatus);
        
          // ✅ Proteção idempotente: verificar conversation_messages PRIMEIRO (antes de qualquer ingestOutbound)
          const existingConv = await db.query.conversationMessages.findFirst({
            where: (cm, { eq }) => eq(cm.externalId, updateKeyId),
          });
          if (existingConv) {
            console.log("[Evolution Webhook] Message already in conversation_messages, skipping:", updateKeyId);
            return;
          }
        
          // Verificar se já existe no banco (tanto em receivedMessages quanto conversationMessages)
          const existingUpdate = await getReceivedMessageByExternalId(updateKeyId, "whatsapp");
          if (existingUpdate) {
            console.log("[Evolution Webhook] Message already exists in DB:", updateKeyId);
            return;
          }
       
          // Buscar mensagem completa na Evolution API
                    let fullMsg: any = null;
                    await new Promise(r => setTimeout(r, 500));
                    for (let attempt = 0; attempt < 3; attempt++) {
                      fullMsg = await fetchMessageFromEvolution(updateKeyId);
                      if (fullMsg) {
                        if (attempt > 0) console.log("[Evolution Webhook] ✅ Message fetched on retry:", attempt + 1);
                        break;
                      }
                      console.log("[Evolution Webhook] ⏳ Media not ready, retry in 500ms (attempt " + (attempt + 1) + "/3)");
                      await new Promise(r => setTimeout(r, 500));
                    }
          if (!fullMsg) {
            console.log("[Evolution Webhook] Could not fetch full message from API, skipping");
            return;
          }
        
          // Extrair dados da mensagem
          const msgKey = fullMsg.key || {};
          const jidToUse = fullMsg.key?.remoteJidAlt || msgKey.remoteJidAlt || msgKey.remoteJid || body?.data?.remoteJid || "";
          const toNumber = normalizeInboundNumber(jidToUse);
          if (!toNumber) {
            console.log("[Evolution Webhook] Could not normalize number:", jidToUse);
            return;
          }
        
          const msgType = fullMsg.messageType || "conversation";
          const msgContent = fullMsg.message || {};
        
          // Extrair texto/caption/mídia baseado no tipo
          let msgText: string | null = null;
          let caption: string | null = null;
          let mediaUrl: string | null = null;
          let mimeType: string | null = null;
          let fileName: string | null = null;
        
          if (msgContent.conversation) {
            msgText = msgContent.conversation;
          } else if (msgContent.extendedTextMessage?.text) {
            msgText = msgContent.extendedTextMessage.text;
          } else if (msgContent.imageMessage) {
            caption = msgContent.imageMessage.caption || null;
            mimeType = msgContent.imageMessage.mimetype || "image/jpeg";
          } else if (msgContent.videoMessage) {
            caption = msgContent.videoMessage.caption || null;
            mimeType = msgContent.videoMessage.mimetype || "video/mp4";
          } else if (msgContent.audioMessage) {
            mimeType = msgContent.audioMessage.mimetype || "audio/ogg";
          } else if (msgContent.documentMessage) {
            caption = msgContent.documentMessage.caption || null;
            mimeType = msgContent.documentMessage.mimetype || "application/octet-stream";
            fileName = msgContent.documentMessage.fileName || null;
          }
        
          // Salvar como outbound
          try {
            // 🎯 Baixar mídia via getBase64FromMediaMessage (formato correto)
            const isMediaMsg = msgType === "imageMessage" || msgType === "videoMessage" || msgType === "audioMessage" || msgType === "documentMessage";
            if (isMediaMsg) {
              try {
                const { uploadToR2 } = await import("./r2-client");
                const EVO_URL2 = process.env.EVOLUTION_API_URL || "https://evolution-api-production-ffea.up.railway.app";
                const EVO_KEY2 = process.env.EVOLUTION_API_KEY || "7296ECE8D5DB-401B-8C39-2147777EA59B";
                const EVO_INSTANCE2 = process.env.EVOLUTION_INSTANCE_NAME || "Meu";
            
                console.log("[Evolution Webhook] Downloading outbound media via getBase64:", msgType, "key:", updateKeyId);
            
                const mediaResponse = await fetch(`${EVO_URL2}/chat/getBase64FromMediaMessage/${EVO_INSTANCE2}`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json", "apikey": EVO_KEY2 },
                  body: JSON.stringify({
                    message: { key: fullMsg.key, message: fullMsg.message, messageTimestamp: fullMsg.messageTimestamp },
                    key: fullMsg.key,
                  }),
                });
            
                if (mediaResponse.ok) {
                  const mediaData = await mediaResponse.json();
                  if (mediaData.base64) {
                    const mediaBuffer = Buffer.from(mediaData.base64, "base64");
                    console.log("[Evolution Webhook] Media downloaded:", mediaBuffer.length, "bytes");
                    const extMap: Record<string, string> = { imageMessage: "jpg", videoMessage: "mp4", audioMessage: "ogg", documentMessage: "pdf" };
                    const ext = fileName ? (fileName.split(".").pop() || extMap[msgType]) : extMap[msgType] || "bin";
                    const mediaFileName = fileName || `sent-${updateKeyId}.${ext}`;
                    const uploadResult = await uploadToR2(mediaBuffer, mediaFileName, mediaData.mimetype || mimeType || "application/octet-stream");
                    mediaUrl = cleanR2Url(uploadResult.url);
                    console.log("[Evolution Webhook] ✅ Outbound media uploaded to R2:", mediaUrl);
                  } else {
                    console.log("[Evolution Webhook] ⚠️ No base64 in response");
                  }
                } else {
                  console.log("[Evolution Webhook] ⚠️ getBase64 failed:", mediaResponse.status);
                }
              } catch (mediaErr) {
                console.error("[Evolution Webhook] ❌ Outbound media download failed:", mediaErr);
              }
            }

            await ingestOutboundConversationMessage({
              provider: "whatsapp",
              toNumber: toNumber,
              fromUserId: 1,
              messageType: msgType as any,
              messageText: msgText,
              caption: caption,
              mediaUrl: mediaUrl,
              mediaId: fullMsg.id || null,
              mimeType: mimeType,
              fileName: fileName,
              fileSize: null,
              externalId: updateKeyId,
              createdAt: fullMsg.messageTimestamp ? new Date(fullMsg.messageTimestamp * 1000) : new Date(),
            });
            console.log("[Evolution Webhook] ✅ Outbound message ingested from messages.update:", updateKeyId, "to:", toNumber);
          } catch (outboundErr) {
            console.error("[Evolution Webhook] ❌ Failed to ingest outbound from update:", outboundErr);
          }
          return;
        } else {
          console.log("[Evolution Webhook] Message status update ignored:", updateStatus, "fromMe:", updateFromMe);
          return;
        }
      }
    }

    // Chats update - pode ser útil para atualizar status
    if (normalizedEvent === "chats_update") {
      console.log("[Evolution Webhook] Chats update event received");
      return;
    }

    // Connection update - quando a conexão é estabelecida
    if (normalizedEvent === "connection_update") {
      console.log("[Evolution Webhook] Connection update event received");
      const payload = body?.data || body;
      const profileName =
        payload?.profileName || payload?.profile?.name || null;
      const profilePicture =
        payload?.profilePictureUrl || payload?.profile?.picture || null;
      console.log("[Evolution Webhook] Connection established:", {
        profileName,
        profilePicture,
      });
      return;
    }

    console.log("[Evolution Webhook] Unhandled event type:", eventName);
  } catch (error) {
    console.error("[Evolution Webhook] Error processing webhook:", error);
    console.error(
      "[Evolution Webhook] Stack:",
      error instanceof Error ? error.stack : ""
    );
    throw error;
  }
}

/**
 * Validate WhatsApp webhook signature using HMAC SHA256
 */
async function validateWhatsAppSignature(
  rawBody: Buffer | string | undefined,
  signature: string
): Promise<boolean> {
  try {
    const db = await getDb();
    if (!db) return false;

    const config = await db
      .select()
      .from(integrationSettings)
      .where(eq(integrationSettings.integrationType, "whatsapp_business"))
      .limit(1);

    if (config.length === 0) {
      console.log(
        "[WhatsApp Webhook] No configuration found, skipping signature validation"
      );
      return true;
    }

    const configData =
      typeof config[0].config === "string"
        ? JSON.parse(config[0].config)
        : config[0].config;
    const appSecret = configData.appSecret;

    if (!appSecret) {
      if (isProduction) {
        console.log(
          "[WhatsApp Webhook] No app secret configured in production"
        );
        return false;
      }
      console.log(
        "[WhatsApp Webhook] No app secret configured, skipping signature validation"
      );
      return true;
    }
    if (!rawBody) {
      console.log(
        "[WhatsApp Webhook] Missing raw body for signature validation"
      );
      return false;
    }

    const payloadBuffer =
      typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
    const expectedSignature =
      "sha256=" +
      crypto
        .createHmac("sha256", appSecret)
        .update(payloadBuffer)
        .digest("hex");

    if (signature.length !== expectedSignature.length) {
      return false;
    }

    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSignature)
    );
  } catch (error) {
    console.error("[WhatsApp Webhook] Signature validation error:", error);
    return false;
  }
}

/**
 * Validate Instagram webhook signature using HMAC SHA256
 */
async function validateInstagramSignature(
  rawBody: Buffer | string | undefined,
  signature: string
): Promise<boolean> {
  try {
    const db = await getDb();
    if (!db) return false;

    const config = await db
      .select()
      .from(integrationSettings)
      .where(eq(integrationSettings.integrationType, "instagram_graph"))
      .limit(1);

    if (config.length === 0) {
      console.log(
        "[Instagram Webhook] No configuration found, skipping signature validation"
      );
      return true;
    }

    const configData =
      typeof config[0].config === "string"
        ? JSON.parse(config[0].config)
        : config[0].config;
    const appSecret = configData.appSecret;

    if (!appSecret) {
      if (isProduction) {
        console.log(
          "[Instagram Webhook] No app secret configured in production"
        );
        return false;
      }
      console.log(
        "[Instagram Webhook] No app secret configured, skipping signature validation"
      );
      return true;
    }
    if (!rawBody) {
      console.log(
        "[Instagram Webhook] Missing raw body for signature validation"
      );
      return false;
    }

    const payloadBuffer =
      typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody;
    const expectedSignature =
      "sha256=" +
      crypto
        .createHmac("sha256", appSecret)
        .update(payloadBuffer)
        .digest("hex");

    if (signature.length !== expectedSignature.length) {
      return false;
    }

    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSignature)
    );
  } catch (error) {
    console.error("[Instagram Webhook] Signature validation error:", error);
    return false;
  }
}

export default router;
// Force rebuild Mon Mar  2 15:42:15 -03 2026
