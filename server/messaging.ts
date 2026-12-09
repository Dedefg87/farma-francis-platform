import { getDb } from "./db";
import { integrationSettings, messages , conversations } from "../drizzle/schema";
import { eq, and , desc, sql } from "drizzle-orm";
import { ingestOutboundConversationMessage } from "./db-messages-outbound";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";

// S3 Client para R2 (uso interno - download de mídia para base64)
const s3Client = new S3Client({
  region: "auto",
  endpoint: "https://816a5ff9c45a435c3a40b4fc262c914c.r2.cloudflarestorage.com",
  credentials: {
    accessKeyId: "debc3a713faeb6d442dab499221ba42f",
    secretAccessKey: "c82abdafb97bf0d1a39e66644c86cacbe373cb6aa2b852ea5786726070a0513c",
  },
  responseChecksumValidation: "WHEN_REQUIRED",
  requestChecksumCalculation: "WHEN_REQUIRED",
});

/**
 * Extrai a key do R2 de uma URL (pública .r2.dev ou interna .cloudflarestorage.com)
 */
function extractR2Key(url: string | null | undefined): string | null {
  if (!url || typeof url !== "string") return null;
  if (url.includes(".r2.") || url.includes("r2.cloudflarestorage.com") || url.includes(".r2.dev") || url.includes("pub-33c481f0a9e94adb8870472308f49471.r2.dev")) {
    try {
      const parsed = new URL(url);
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length < 2) return null;
      return parts.slice(1).join("/");
    } catch {
      return null;
    }
  }
  // Non-R2 paths (e.g. evolution-api/...): return as-is so getMediaAsBase64 can handle them
  if (!url.startsWith("http") && !url.startsWith("data:")) return url;
  // HTTP URLs: return as-is, getMediaAsBase64 will fetch via HTTP
  return url;
}

/**
 * Baixa mídia do R2 e retorna como base64 puro (sem prefixo data:)
 * Usado para enviar mídia à Evolution API que não acessa URLs do R2
 */
async function getMediaAsBase64(urlOrKey: string): Promise<{ base64: string; mimetype: string }> {
  if (!urlOrKey) throw new Error("Media URL or key is empty");
  // Handle data: URLs
  if (urlOrKey.startsWith("data:")) {
    const m = urlOrKey.match(/^data:([^;]+);base64,(.*)$/s);
    if (m) return { base64: m[2], mimetype: m[1] };
  }
  // Determine R2 key from URL or path
  let r2Key: string | null = null;
  if (urlOrKey.includes(".r2.dev") || urlOrKey.includes("r2.cloudflarestorage.com")) {
    try { r2Key = new URL(urlOrKey).pathname.split("/").filter(Boolean).join("/"); } catch {}
  } else if (!urlOrKey.startsWith("http") && !urlOrKey.startsWith("data:")) {
    r2Key = urlOrKey;
  }
  // Try R2 first (with and without URL decoding)
  if (r2Key) {
    const keysToTry = [r2Key];
    if (!r2Key.startsWith("media/")) keysToTry.push("media/" + r2Key);
    if (!r2Key.startsWith("messages/")) keysToTry.push("messages/" + r2Key);
    if (!r2Key.startsWith("evolution-api/")) keysToTry.push("evolution-api/" + r2Key);
    try { const decoded = decodeURIComponent(r2Key); if (decoded !== r2Key) keysToTry.push(decoded); } catch {}
    // FIX DEFINITIVO: Evolution grava chaves com @ literal (ex: @lid), DB guarda %40 (URL-encoded)
    // -> tentar tantas variantes quantas forem necessarias ate achar o objeto
    const decodedPrefixed = (function(){
      const out = [];
      try {
        const dec = decodeURIComponent(r2Key);
        if (dec !== r2Key) {
          out.push(dec);
          const pfs = ["media/", "messages/", "evolution-api/"];
          for (const p of pfs) {
            const c = p + dec;
            if (keysToTry.indexOf(c) === -1) out.push(c);
          }
        }
      } catch (e) {}
      return out;
    })();
    for (const c of decodedPrefixed) keysToTry.push(c);
    for (const key of keysToTry) {
      try {
        const command = new GetObjectCommand({ Bucket: "farmafranciswhatsappmedia", Key: key });
        const response = await s3Client.send(command);
        const chunks: Buffer[] = [];
        for await (const chunk of response.Body as any) { chunks.push(Buffer.from(chunk)); }
        const buffer = Buffer.concat(chunks);
        const base64 = buffer.toString("base64");
        const mimetype = response.ContentType || "application/octet-stream";
        const MAX_BASE64_SIZE = 5 * 1024 * 1024;
        if (base64.length > MAX_BASE64_SIZE) {
          throw new Error("Mídia muito grande (" + (base64.length / 1024 / 1024).toFixed(1) + "MB). Limite: 5MB.");
        }
        return { base64, mimetype };
      } catch (e: any) {
        console.log("[getMediaAsBase64] R2 failed for key: " + String(key).substring(0, 80) + " - " + String(e.message || e).substring(0, 100));
      }
    }
  }
  // Fallback: chave R2 pura via URL publica (mesmo mecanismo que o frontend usa para exibir)
  if (r2Key && !urlOrKey.startsWith("http") && !urlOrKey.startsWith("data:")) {
    const publicBase = process.env.VITE_PUBLIC_R2_URL || "https://pub-33c481f0a9e94adb8870472308f49471.r2.dev";
    try {
      const publicUrl = (publicBase.endsWith("/") ? publicBase.slice(0, -1) : publicBase) + "/" + r2Key;
      console.log("[getMediaAsBase64] Trying public R2 URL:", publicUrl.substring(0, 120));
      const resp = await fetch(publicUrl, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
      if (resp.ok) {
        const ctype = resp.headers.get("content-type") || "";
        if (!ctype.includes("text/html") && !ctype.includes("text/plain")) {
          const buf = Buffer.from(await resp.arrayBuffer());
          if (buf.length > 0) {
            const b64 = buf.toString("base64");
            if (b64.length <= 5 * 1024 * 1024) {
              console.log("[getMediaAsBase64] Got media from public R2 URL:", buf.length, "bytes");
              return { base64: b64, mimetype: ctype || "application/octet-stream" };
            }
          }
        }
      }
    } catch (e) {
      console.log("[getMediaAsBase64] Public R2 URL fallback failed:", String((e as any).message || e).substring(0, 100));
    }
  }

  // Fallback: fetch via HTTP
  if (urlOrKey.startsWith("http")) {
    const response = await fetch(urlOrKey, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const buffer = Buffer.from(await response.arrayBuffer());
    const base64 = buffer.toString("base64");
    const mimetype = response.headers.get("content-type") || "application/octet-stream";
    if (base64.length > 5 * 1024 * 1024) throw new Error("Media too large");
    return { base64, mimetype };
  }
  // Fallback: try fetching from Evolution API server (for files not in R2)
  // The path format is usually: evolution-api/{instanceId}/{jid}/imageMessage/{timestamp}_ACEBFD6FB4C9860
  // We use /message/download/{instanceName} endpoint with the full path to retrieve the media.
  if (urlOrKey.startsWith("evolution-api/") || urlOrKey.includes("evolution-api/")) {
    try {
      const config = await getEvolutionConfig();
      if (config) {
        const decodedPath = urlOrKey.includes("%40") ? decodeURIComponent(urlOrKey) : urlOrKey;
        // Try /message/download/{instanceName} endpoint (v2)
        const downloadUrl = `${config.apiUrl}/message/download/${config.instanceName}`;
        console.log("[getMediaAsBase64] Trying Evolution API download:", downloadUrl);

        const evoResp = await fetch(downloadUrl, {
          method: "POST",
          headers: {
            "apikey": config.apiKey,
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0"
          },
          body: JSON.stringify({
            messageId: decodedPath.split("/").pop() || decodedPath,
            mediaPath: decodedPath,
          }),
          signal: AbortSignal.timeout(15000)
        });
        console.log("[getMediaAsBase64] Evolution API download response:", evoResp.status);

        if (!evoResp.ok) {
          // If /message/download fails, try /chat/getBase64FromMediaMessage with URL proxy
          const proxyUrl = `${config.apiUrl}/chat/getBase64FromMediaMessage/${config.instanceName}`;
          console.log("[getMediaAsBase64] Trying Evolution API proxy:", proxyUrl.substring(0, 120));
          const proxyResp = await fetch(proxyUrl, {
            method: "POST",
            headers: {
              "apikey": config.apiKey,
              "Content-Type": "application/json",
              "User-Agent": "Mozilla/5.0"
            },
            body: JSON.stringify({ url: config.apiUrl + "/" + decodedPath }),
            signal: AbortSignal.timeout(15000)
          });
          console.log("[getMediaAsBase64] Evolution API proxy response:", proxyResp.status);
          if (proxyResp.ok) {
            const result = await proxyResp.json();
            if (result?.url || result?.mediaUrl) {
              const mediaUrl = result.url || result.mediaUrl;
              console.log("[getMediaAsBase64] Got media URL from proxy:", (mediaUrl as string)?.substring(0, 80));
              const mediaFetch = await fetch(mediaUrl, {
                headers: { "User-Agent": "Mozilla/5.0" },
                signal: AbortSignal.timeout(15000)
              });
              if (mediaFetch.ok) {
                const ctype = mediaFetch.headers.get("content-type") || "";
                if (!ctype.includes("text/html") && !ctype.includes("text/plain") && !ctype.includes("application/json")) {
                  const buf = Buffer.from(await mediaFetch.arrayBuffer());
                  if (buf.length > 0 && buf.length < 10 * 1024 * 1024) {
                    const b64 = buf.toString("base64");
                    const mt = ctype || "application/octet-stream";
                    console.log("[getMediaAsBase64] Got media from proxy URL:", buf.length, "bytes");
                    return { base64: b64, mimetype: mt };
                  }
                }
              }
            } else if (result?.base64 && typeof result.base64 === "string") {
              const b64 = result.base64;
              const mt = (result.mimetype || result.mimeType || "application/octet-stream") as string;
              console.log("[getMediaAsBase64] Got base64 from proxy:", b64.length, "chars");
              return { base64: b64, mimetype: mt };
            }
          }
        } else {
          const result = await evoResp.json();
          if (result?.url || result?.mediaUrl) {
            const mediaUrl = result.url || result.mediaUrl;
            console.log("[getMediaAsBase64] Got media URL from download:", (mediaUrl as string)?.substring(0, 80));
            const mediaFetch = await fetch(mediaUrl, {
              headers: { "User-Agent": "Mozilla/5.0" },
              signal: AbortSignal.timeout(20000)
            });
            if (mediaFetch.ok) {
              const ctype = mediaFetch.headers.get("content-type") || "";
              if (!ctype.includes("text/html") && !ctype.includes("text/plain") && !ctype.includes("application/json")) {
                const buf = Buffer.from(await mediaFetch.arrayBuffer());
                if (buf.length > 0 && buf.length < 10 * 1024 * 1024) {
                  const b64 = buf.toString("base64");
                  const mt = ctype || "application/octet-stream";
                  console.log("[getMediaAsBase64] Got media from download URL:", buf.length, "bytes");
                  return { base64: b64, mimetype: mt };
                }
              }
            }
          }
        }
      }
    } catch (e: any) {
      console.log("[getMediaAsBase64] Evolution API fallback failed:", String(e.message || e).substring(0, 150));
    }
  }
  throw new Error("Could not fetch media: " + String(urlOrKey).substring(0, 100));
}

function normalizeWhatsAppNumber(value: string) {
  return value.replace(/\D/g, "");
}

async function getIntegrationConfig(
  type: "whatsapp_business" | "instagram_graph" | "evolution_api"
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const [config] = await db
    .select()
    .from(integrationSettings)
    .where(eq(integrationSettings.integrationType, type))
    .limit(1);

  if (!config || !config.isActive) {
    throw new Error(`${type} configuration not found or inactive`);
  }

  const configData =
    typeof config.config === "string"
      ? JSON.parse(config.config)
      : config.config;
  return { configData, configId: config.id };
}

async function getEvolutionConfig(overrideInstance?: string | null) {
  try {
    const db = await getDb();
    const rows = db
      ? await db.select().from(integrationSettings).where(eq(integrationSettings.integrationType, "evolution_api"))
      : [];
    const parsed = rows.map((r: any) => {
      let cfg = (r as any).config;
      if (typeof cfg === "string") { try { cfg = JSON.parse(cfg); } catch { /* config invalido */ } }
      if (typeof cfg === "string") { try { cfg = JSON.parse(cfg); } catch { /* config invalido */ } }
      return cfg && typeof cfg === "object" ? (cfg as Record<string, any>) : {};
    });
    const target = overrideInstance ? String(overrideInstance).trim().toLowerCase() : "";
    const chosen =
      (target ? parsed.find((x) => x.instanceName && String(x.instanceName).trim().toLowerCase() === target) : undefined) ||
      parsed.find((x) => x.instanceName && x.apiUrl && x.apiKey) ||
      parsed[0] ||
      {};
    const apiUrl = chosen.apiUrl || process.env.EVOLUTION_API_URL || "";
    const apiKey = chosen.apiKey || process.env.EVOLUTION_API_KEY || "";
    const instanceName = chosen.instanceName || process.env.EVOLUTION_INSTANCE_NAME || "";
    if (!apiUrl || !apiKey || !instanceName) return null;
    return { apiUrl, apiKey, instanceName };
  } catch {
    return null;
  }
}

async function resolveInstanceName(to?: string | null, explicit?: string | null): Promise<string | null> {
  if (explicit && String(explicit).trim()) return String(explicit).trim();
  try {
    const digits = String(to || "").replace(/[^0-9]/g, "");
    if (!digits) return null;
    const db = await getDb();
    if (!db) return null;
    const [exact] = await db
      .select({ instanceName: conversations.instanceName })
      .from(conversations)
      .where(eq(conversations.customerPhone, String(to)))
      .orderBy(desc(conversations.lastMessageAt))
      .limit(1);
    if (exact?.instanceName) return exact.instanceName;
    const last8 = digits.slice(-8);
    if (last8.length === 8) {
      const [bySuffix] = await db
        .select({ instanceName: conversations.instanceName })
        .from(conversations)
        .where(sql`${conversations.customerPhone} LIKE ${"%" + last8}`)
        .orderBy(desc(conversations.lastMessageAt))
        .limit(1);
      if (bySuffix?.instanceName) return bySuffix.instanceName;
    }
    return null;
  } catch {
    return null;
  }
}

async function sendEvolutionText(params: { to: string; message: string; replyToMessageId?: string; remoteJid?: string; replyToContent?: string; replyToFromMe?: boolean; instanceName?: string }) {
  const config = await getEvolutionConfig(params.instanceName);
  if (!config) {
    throw new Error("Evolution API configuration not found or incomplete");
  }

  // Construir o payload base
  const payload: any = {
    number: normalizeWhatsAppNumber(params.to),
    text: params.message,
  };

  // Se temos replyToMessageId, adicionar quoted completo
  // Evolution API v2 exige: key.id + message.conversation (ambos obrigatorios)
  console.log("[sendEvolutionText] replyToMessageId received:", params.replyToMessageId, "type:", typeof params.replyToMessageId, "truthy:", !!params.replyToMessageId);
  console.log("[sendEvolutionText] replyToContent:", params.replyToContent?.substring(0,50), "remoteJid:", params.remoteJid, "fromMe:", params.replyToFromMe);
  if (params.replyToMessageId) {
    const remoteJid = params.remoteJid || (params.to ? params.to.replace(/D/g, "") + "@s.whatsapp.net" : undefined);
    payload.quoted = {
      key: {
        id: params.replyToMessageId,
        remoteJid: remoteJid,
        fromMe: params.replyToFromMe ?? false,
      },
      message: {
        conversation: params.replyToContent || "[Mensagem citada]",
      },
    };
    console.log("[EVO-REPLY] id:"+params.replyToMessageId+" jid:"+remoteJid+" fromMe:"+(params.replyToFromMe??false));
  } else {
    console.log("[EVO-REPLY] sem replyToMessageId - quoted nao adicionado");
  }

  const response = await fetch(
    `${config.apiUrl}/message/sendText/${config.instanceName}`,
    {
      method: "POST",
      headers: {
        apikey: config.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Evolution API error: ${response.status} - ${error}`);
  }

  const result = await response.json();
  console.log("[sendEvolutionText] response:", JSON.stringify(result).substring(0, 500));
  return result;
}

/**
 * Fetch profile info from Evolution API
 */
export async function fetchEvolutionProfile(phone: string) {
  const config = await getEvolutionConfig();
  if (!config) {
    return null;
  }

  try {
    const response = await fetch(
      `${config.apiUrl}/chat/fetchProfile/${config.instanceName}`,
      {
        method: "POST",
        headers: {
          apikey: config.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          number: normalizeWhatsAppNumber(phone),
        }),
      }
    );

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    return {
      name: data.name || data.pushname || null,
      profilePicture: data.picture || data.profilePictureUrl || null,
      phone: phone,
    };
  } catch (error) {
    console.error("[Evolution API] Error fetching profile:", error);
    return null;
  }
}

/**
 * Fetch Instagram user profile (name + profile picture) via Graph API.
 * Requires instagram_manage_messages / IGSID lookup permission on the token.
 */
export async function fetchInstagramProfile(igsid: string) {
  try {
    const { configData } = await getIntegrationConfig("instagram_graph");
    const token = configData.accessToken as string | undefined;
    if (!token || !igsid) return null;

    const response = await fetch(
      `https://graph.facebook.com/v18.0/${igsid}?fields=name,username,profile_pic&access_token=${encodeURIComponent(token)}`,
      { signal: AbortSignal.timeout(10000) }
    );

    if (!response.ok) {
      console.warn("[Instagram Profile] fetch failed:", response.status);
      return null;
    }

    const data = await response.json();
    return {
      name: data.name || data.username || null,
      profilePicture: data.profile_pic || null,
    };
  } catch (error) {
    console.error("[Instagram Profile] Error fetching profile:", error);
    return null;
  }
}

/**
 * Send a text or media message via WhatsApp Business API (Evolution API)
 */
export async function sendWhatsAppMessage(params: {
  to: string;
  message?: string;
  replyToMessageId?: string;
  replyToRemoteJid?: string;
  replyToContent?: string; // texto da mensagem original (para quoted.conversation)
  replyToFromMe?: boolean; // se a mensagem original foi enviada por nos
  mediaUrl?: string;
  mediaType?: string; // MIME type (ex: audio/ogg, image/webp, image/jpeg, video/mp4, application/pdf)
  fileName?: string;
  caption?: string;
  senderId?: string | number;
  senderName?: string;
  senderPosition?: string;
  instanceName?: string;
  viewOnce?: boolean;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // [FIX] Roteamento: responder pela instancia do numero que o cliente chamou (fallback padrao)
  const resolvedInstance = await resolveInstanceName(params.to, params.instanceName);

  // Build message with sender identification if provided
  let finalMessage = params.message;
  if (params.senderName) {
    const senderLabel = String(params.senderName).trim().split("*").join("").split("_").join("").split("~").join("");
    finalMessage = `*${senderLabel}:*\n${finalMessage}`;
  }

  // If mediaUrl is provided, send media message via appropriate Evolution API endpoint
  if (params.mediaUrl) {
    const isAudio = params.mediaType?.startsWith("audio/");
    const isSticker = params.mediaType?.includes("webp") || params.fileName?.endsWith(".webp");

    // Áudio / voz: usar endpoint dedicado sendWhatsAppAudio
    if (isAudio) {
      const evolutionConfig = await getEvolutionConfig(resolvedInstance);
      if (!evolutionConfig) throw new Error("Evolution API config not found for audio");

      let mediaBase64: string;
      let mediaMimetype: string;
      try {
        const fileKey = extractR2Key(params.mediaUrl!);
        const media = await getMediaAsBase64(fileKey || params.mediaUrl!);
        mediaBase64 = media.base64;
        mediaMimetype = media.mimetype || "audio/ogg; codecs=opus";
      } catch (err) {
        console.error("[sendWhatsAppMessage] Erro ao preparar áudio:", err);
        throw new Error("Falha ao preparar midia de audio: " + (err as Error).message);
      }

      const audioMimetype = mediaMimetype.includes("audio/") ? mediaMimetype : "audio/ogg; codecs=opus";
      const response = await fetch(
        `${evolutionConfig.apiUrl}/message/sendWhatsAppAudio/${evolutionConfig.instanceName}`,
        {
          method: "POST",
          headers: { apikey: evolutionConfig.apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({
            number: normalizeWhatsAppNumber(params.to),
            audio: mediaBase64,
            encoding: "base64",
            mimetype: audioMimetype,
            fileName: params.fileName || "audio.ogg",
          }),
        }
      );
      if (!response.ok) {
        const error = await response.text();
        throw new Error("Evolution API audio error: " + response.status + " - " + error);
      }
      const result = await response.json();
      await db.insert(messages).values({
        channel: "whatsapp",
        direction: "outbound",
        content: params.caption || "",
        messageId: result?.key?.id || null,
        status: "sent",
        metadata: JSON.stringify({
          mediaUrl: params.mediaUrl,
          mediaType: "audio",
          caption: params.caption || "",
        }),
      });
      await ingestOutboundConversationMessage({
        provider: "whatsapp",
        toNumber: params.to,
        fromUserId: params.senderId ?? 1,
        fromUserName: params.senderName || null,
        fromUserPosition: params.senderPosition || null,
        messageType: "audio",
        messageText: params.caption || "",
        externalId: result?.key?.id || null,
        instanceName: resolvedInstance, // ✅ Roteamento: conversa da instância que enviou
      });
      return { success: true, messageId: result?.key?.id || null, to: params.to };
    }

    // Imagem / vídeo / documento / figurinha: usar endpoint sendMedia
    const result = await sendWhatsAppViewOnceMedia({
      to: params.to,
      instanceName: resolvedInstance,
      mediaUrl: params.mediaUrl,
      mediaType: isSticker ? "image" : (params.mediaType?.startsWith("video/") ? "video" : "image"),
      caption: params.caption || finalMessage,
      senderId: params.senderId,
      senderName: params.senderName,
      senderPosition: params.senderPosition,
    });

    // Salvar no conversation_messages com o tipo correto
    try {
      const msgType = isSticker ? "image" : (params.mediaType?.startsWith("video/") ? "video" : (params.mediaType?.startsWith("audio/") ? "audio" : "file"));
      await ingestOutboundConversationMessage({
        provider: "whatsapp",
        toNumber: params.to,
        fromUserId: params.senderId ?? 1,
        fromUserName: params.senderName || null,
        fromUserPosition: params.senderPosition || null,
        messageType: msgType,
        messageText: params.caption || params.message || `[Mídia: ${params.fileName || "arquivo"}]`,
        externalId: result?.messageId || null,
        fileUrl: params.mediaUrl,
        fileName: params.fileName,
        fileType: params.mediaType,
        fileSize: undefined,
        instanceName: resolvedInstance, // ✅ Roteamento: conversa da instância que enviou
      });
    } catch (saveErr) {
      console.error("[sendWhatsAppMessage] Falha ao salvar mensagem de mídia:", saveErr);
    }

    return result;
  }

  const evolutionConfig = await getEvolutionConfig(resolvedInstance);
  if (evolutionConfig) {
    const result = await sendEvolutionText({
          to: params.to,
      instanceName: resolvedInstance,
          message: finalMessage,
          replyToMessageId: params.replyToMessageId,
          remoteJid: params.replyToRemoteJid,
          replyToContent: params.replyToContent,
          replyToFromMe: params.replyToFromMe,
        });
    await db.insert(messages).values({
      channel: "whatsapp",
      direction: "outbound",
      content: params.message,
      messageId: result?.key?.id || null,
      status: "sent",
    });

      // Also save to conversation_messages for visibility in chat
      await ingestOutboundConversationMessage({
        provider: "whatsapp",
        toNumber: params.to,
        fromUserId: params.senderId ?? 1,
        fromUserName: params.senderName || null,
        fromUserPosition: params.senderPosition || null,
        messageType: "text",
        messageText: params.message,
        externalId: result?.key?.id || null,
        replyToExternalId: params.replyToMessageId || null, // ✅ Salvar referência do reply
        replyToContent: params.replyToContent || null, // ✅ Salvar conteúdo da mensagem citada
        instanceName: resolvedInstance, // ✅ Roteamento: conversa da instância que enviou
      });
    return { success: true, messageId: result?.key?.id || null, to: params.to };
  }

  const { configData } = await getIntegrationConfig("whatsapp_business");
  const token = configData.accessToken;
  const phoneNumberId = configData.phoneNumberId;

  if (!token || !phoneNumberId) {
    throw new Error(
      "WhatsApp configuration missing accessToken or phoneNumberId"
    );
  }

  // Prepare request body
  const body: unknown = {
    messaging_product: "whatsapp",
    to: normalizeWhatsAppNumber(params.to),
    type: "text",
    text: {
      body: finalMessage,
    },
  };

  if (params.replyToMessageId) {
    body.context = {
      message_id: params.replyToMessageId,
    };
  }

  // Send message via WhatsApp API
  const response = await fetch(
    `https://graph.facebook.com/v18.0/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    console.error("[WhatsApp Send] Error:", error);
    throw new Error(`WhatsApp API error: ${response.status} - ${error}`);
  }

  const result = await response.json();

  // Save sent message to database
  await db.insert(messages).values({
    channel: "whatsapp",
    direction: "outbound",
    content: params.message,
    messageId: result.messages[0].id,
    status: "sent",
  });

  console.log(
    `[WhatsApp Send] Message sent to ${params.to}: ${result.messages[0].id}`
  );

  return {
    success: true,
    messageId: result.messages[0].id,
    to: params.to,
  };
}

/**
 * Send an image via WhatsApp Business API
 */
export async function sendWhatsAppImage(params: {
  to: string;
  imageUrl: string;
  caption?: string;
  senderId?: string | number;
  senderName?: string;
  senderPosition?: string;
  instanceName?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // Build caption with sender identification if provided
  let finalCaption = params.caption || "";
  if (params.senderName) {
    const senderLabel = String(params.senderName).trim().split("*").join("").split("_").join("").split("~").join("");
    finalCaption = `*${senderLabel}:*\n${params.caption || ""}`;
  }

  const _instName = (params as any).instanceName || await resolveInstanceName((params as any).to);
  const evolutionConfig = await getEvolutionConfig(_instName);
  if (evolutionConfig) {
    // Converter mídia do R2 para base64 puro (Evolution não acessa URLs do R2)
    let mediaBase64: string;
    let mediaMimetype: string;

    try {
      const fileKey = extractR2Key(params.imageUrl);
const media = await getMediaAsBase64(fileKey || params.imageUrl || params.mediaUrl || "");
      mediaBase64 = media.base64;
      mediaMimetype = media.mimetype;
    } catch (err) {
      console.error("[sendWhatsAppImage] Erro ao converter para base64:", err);
      throw new Error(`Falha ao preparar mídia para Evolution API: ${(err as Error).message}`);
    }

    // Usar endpoint correto de mídia para enviar imagem (não como texto!)
    const response = await fetch(
      `${evolutionConfig.apiUrl}/message/sendMedia/${evolutionConfig.instanceName}`,
      {
        method: "POST",
        headers: {
          apikey: evolutionConfig.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          number: normalizeWhatsAppNumber(params.to),
          mediatype: "image",
          media: mediaBase64, // base64 puro, sem prefixo data:
          caption: finalCaption || undefined,
          mimetype: mediaMimetype,
        }),
      }
    );

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Evolution API error: ${response.status} - ${error}`);
    }

    const result = await response.json();
    await db.insert(messages).values({
      channel: "whatsapp",
      direction: "outbound",
      content: finalCaption,
      messageId: result?.key?.id || null,
      status: "sent",
      metadata: JSON.stringify({
        imageUrl: params.imageUrl,
        caption: finalCaption,
      }),
    });

    // Also save to conversation_messages for visibility in chat
    await ingestOutboundConversationMessage({
      provider: "whatsapp",
      toNumber: params.to,
      fromUserId: params.senderId ?? 1,
      messageType: "image",
      messageText: finalCaption,
      mediaUrl: params.imageUrl,
      mimeType: mediaMimetype,
      fileName: params.imageUrl.split("/").pop() || "imagem.jpg",
      externalId: result?.key?.id || null,
    });

    return { success: true, messageId: result?.key?.id || null, to: params.to };
  }

  const { configData } = await getIntegrationConfig("whatsapp_business");
  const token = configData.accessToken;
  const phoneNumberId = configData.phoneNumberId;

  if (!token || !phoneNumberId) {
    throw new Error(
      "WhatsApp configuration missing accessToken or phoneNumberId"
    );
  }

  const body = {
    messaging_product: "whatsapp",
    to: normalizeWhatsAppNumber(params.to),
    type: "image",
    image: {
      link: params.imageUrl,
      caption: finalCaption,
    },
  };

  const response = await fetch(
    `https://graph.facebook.com/v18.0/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`WhatsApp API error: ${response.status} - ${error}`);
  }

  const result = await response.json();

  await db.insert(messages).values({
    channel: "whatsapp",
    direction: "outbound",
    content: finalCaption,
    messageId: result.messages[0].id,
    status: "sent",
    metadata: JSON.stringify({
      imageUrl: params.imageUrl,
      caption: finalCaption,
    }),
  });

  // Also save to conversation_messages for visibility in chat
  await ingestOutboundConversationMessage({
    provider: "whatsapp",
    toNumber: params.to,
    fromUserId: params.senderId ?? 1,
    messageType: "image",
    messageText: finalCaption,
    mediaUrl: params.imageUrl,
    mimeType: "image/jpeg",
    fileName: params.imageUrl.split("/").pop() || "imagem.jpg",
    externalId: result.messages[0].id,
  });

  return {
    success: true,
    messageId: result.messages[0].id,
    to: params.to,
  };
}

/**
 * Send an Instagram text message
 */
export async function sendInstagramMessage(params: {
  to: string;
  message: string;
  mediaUrl?: string;
  caption?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const { configData } = await getIntegrationConfig("instagram_graph");
  const token = configData.accessToken as string | undefined;
  const igsid = configData.igsid as string | undefined;

  if (!token || !igsid) {
    throw new Error("Instagram configuration missing accessToken or igsid");
  }

  const messageText = params.message;

  const body = {
    messaging_product: "instagram",
    recipient_id: params.to,
    message: {
      text: {
        body: messageText,
      },
    },
  };

  const response = await fetch(
    `https://graph.facebook.com/v18.0/${igsid}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Instagram API error: ${response.status} - ${error}`);
  }

  const result = await response.json();

  await db.insert(messages).values({
    channel: "instagram",
    direction: "outbound",
    content: messageText,
    messageId: result?.messageId || null,
    status: "sent",
  });

  return {
    success: true,
    messageId: result?.messageId || null,
    to: params.to,
  };
}

/**
 * Send an Instagram image
 */
export async function sendInstagramImage(params: {
  to: string;
  imageUrl: string;
  caption?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const { configData } = await getIntegrationConfig("instagram_graph");
  const token = configData.accessToken as string | undefined;
  const igsid = configData.igsid as string | undefined;

  if (!token || !igsid) {
    throw new Error("Instagram configuration missing accessToken or igsid");
  }

  const body = {
    messaging_product: "instagram",
    recipient_id: params.to,
    message: {
      image: {
        link: params.imageUrl,
        caption: params.caption,
      },
    },
  };

  const response = await fetch(
    `https://graph.facebook.com/v18.0/${igsid}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Instagram API error: ${response.status} - ${error}`);
  }

  const result = await response.json();

  await db.insert(messages).values({
    channel: "instagram",
    direction: "outbound",
    content: params.caption || "[Image]",
    messageId: result?.messageId || null,
    status: "sent",
    metadata: JSON.stringify({
      imageUrl: params.imageUrl,
      caption: params.caption,
    }),
  });

  return {
    success: true,
    messageId: result?.messageId || null,
    to: params.to,
  };
}

/**
 * Send a WhatsApp message reaction via Evolution API
 */
export async function sendWhatsAppReaction(params: {
  to: string;
  messageId: string;
  emoji: string;
  instanceName?: string;
}) {
  const config = await getEvolutionConfig(params.instanceName);
  if (!config) throw new Error("Evolution API config not found for reaction");
  const response = await fetch(
    `${config.apiUrl}/message/sendReaction/${config.instanceName}`,
    {
      method: "POST",
      headers: { apikey: config.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        key: { remoteJid: normalizeWhatsAppNumber(params.to) + "@s.whatsapp.net", fromMe: false, id: params.messageId },
        reaction: params.emoji,
      }),
    }
  );
  if (!response.ok) {
    const error = await response.text();
    console.error("[Reaction] Evolution API error:", response.status, error);
    throw new Error(`Evolution API reaction error: ${response.status}`);
  }
  const result = await response.json();
  console.log("[Reaction] Sent:", JSON.stringify(result).substring(0, 200));
  return result;
}

/**
 * Send a document via WhatsApp Business API
 */
export async function sendWhatsAppDocument(params: {
  to: string;
  documentUrl: string;
  fileName: string;
  caption?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const { configData } = await getIntegrationConfig("whatsapp_business");
  const token = configData.accessToken;
  const phoneNumberId = configData.phoneNumberId;

  if (!token || !phoneNumberId) {
    throw new Error(
      "WhatsApp configuration missing accessToken or phoneNumberId"
    );
  }

  const body = {
    messaging_product: "whatsapp",
    to: normalizeWhatsAppNumber(params.to),
    type: "document",
    document: {
      link: params.documentUrl,
      caption: params.caption,
      filename: params.fileName,
    },
  };

  const response = await fetch(
    `https://graph.facebook.com/v18.0/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`WhatsApp API error: ${response.status} - ${error}`);
  }

  const result = await response.json();

  await db.insert(messages).values({
    channel: "whatsapp",
    direction: "outbound",
    content: params.caption || params.fileName,
    messageId: result.messages[0].id,
    status: "sent",
  });

  return {
    success: true,
    messageId: result.messages[0].id,
    to: params.to,
  };
}

/**
 * Send an Instagram document
 */
export async function sendInstagramDocument(params: {
  to: string;
  documentUrl: string;
  fileName: string;
  caption?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const { configData } = await getIntegrationConfig("instagram_graph");
  const token = configData.accessToken as string | undefined;
  const igsid = configData.igsid as string | undefined;

  if (!token || !igsid) {
    throw new Error("Instagram configuration missing accessToken or igsid");
  }

  const body = {
    messaging_product: "instagram",
    recipient_id: params.to,
    message: {
      attachment: {
        type: "MEDIA",
        payload: {
          url: params.documentUrl,
          is_video: false,
        },
      },
    },
  };

  const response = await fetch(
    `https://graph.facebook.com/v18.0/${igsid}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Instagram API error: ${response.status} - ${error}`);
  }

  const result = await response.json();

  await db.insert(messages).values({
    channel: "instagram",
    direction: "outbound",
    content: params.caption || params.fileName,
    messageId: result?.messageId || null,
    status: "sent",
  });

  return {
    success: true,
    messageId: result?.messageId || null,
    to: params.to,
  };
}

/**
 * Send any media file via WhatsApp (generic function)
 */
export async function sendWhatsAppMedia(params: {
  to: string;
  mediaUrl: string;
  mediaType: "image" | "video" | "audio" | "document";
  fileName?: string;
  caption?: string;
}) {
  // Route to appropriate function based on media type
  switch (params.mediaType) {
    case "image":
      return await sendWhatsAppImage({
        to: params.to,
        imageUrl: params.mediaUrl,
        caption: params.caption,
      });
    case "video":
      // For video, we'd need a sendWhatsAppVideo function
      throw new Error("Video sending not implemented yet");
    case "audio":
      // For audio, we'd need a sendWhatsAppAudio function
      throw new Error("Audio sending not implemented yet");
    case "document":
      return await sendWhatsAppDocument({
        to: params.to,
        documentUrl: params.mediaUrl,
        fileName: params.fileName || "document",
        caption: params.caption,
      });
    default:
      throw new Error(`Unsupported media type: ${params.mediaType}`);
  }
}

/**
 * Send a view-once (disappearing) image or video via WhatsApp Business API
 */
export async function sendWhatsAppAudio(params: {
  to: string;
  mediaUrl: string;
  caption?: string;
  senderId?: string | number;
  senderName?: string;
  senderPosition?: string;
  instanceName?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const _instName = (params as any).instanceName || await resolveInstanceName((params as any).to);
  const evolutionConfig = await getEvolutionConfig(_instName);
  if (evolutionConfig) {
    let mediaBase64: string;
    let mediaMimetype: string;
    try {
      const fileKey = extractR2Key(params.mediaUrl);
      const media = await getMediaAsBase64(fileKey || params.mediaUrl || "");
      mediaBase64 = media.base64;
      mediaMimetype = media.mimetype || "audio/ogg; codecs=opus";
    } catch (err) {
      console.error("[sendWhatsAppAudio] Erro ao converter para base64:", err);
      throw new Error("Falha ao preparar midia para Evolution API: " + (err as Error).message);
    }

    // WhatsApp voice notes: Opus em container Ogg. Usar endpoint dedicado com campo 'audio'.
    const audioMimetype = mediaMimetype.includes("audio/") ? mediaMimetype : "audio/ogg; codecs=opus";
    const response = await fetch(
      `${evolutionConfig.apiUrl}/message/sendWhatsAppAudio/${evolutionConfig.instanceName}`,
      {
        method: "POST",
        headers: { apikey: evolutionConfig.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          number: normalizeWhatsAppNumber(params.to),
          audio: mediaBase64,
          encoding: "base64",
          mimetype: audioMimetype,
          fileName: "audio.ogg",
        }),
      }
    );

    if (!response.ok) {
      const error = await response.text();
      throw new Error("Evolution API error: " + response.status + " - " + error);
    }

    const result = await response.json();
    await db.insert(messages).values({
      channel: "whatsapp",
      direction: "outbound",
      content: params.caption || "",
      messageId: result?.key?.id || null,
      status: "sent",
      metadata: JSON.stringify({
        mediaUrl: params.mediaUrl,
        mediaType: "audio",
        caption: params.caption || "",
        viewOnce: false,
      }),
    });
    return { success: true, messageId: result?.key?.id || null, to: params.to };
  }
  throw new Error("Evolution API not configured for audio send");
}

export async function sendWhatsAppViewOnceMedia(params: {
  to: string;
  mediaUrl: string;
  mediaType: "image" | "video";
  caption?: string;
  senderId?: string | number;
  senderName?: string;
  senderPosition?: string;
  instanceName?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  // Build caption with sender identification if provided
  let finalCaption = params.caption || `""`;
  if (params.senderName) {
    const senderLabel = String(params.senderName).trim().split("*").join("").split("_").join("").split("~").join("");
    finalCaption = `*${senderLabel}:*\n${params.caption || ""}`;
  }

  const _instName = (params as any).instanceName || await resolveInstanceName((params as any).to);
  const evolutionConfig = await getEvolutionConfig(_instName);
  if (evolutionConfig) {
    // Converter mídia do R2 para base64 puro
    let mediaBase64: string;
    let mediaMimetype: string;

    try {
      const fileKey = extractR2Key(params.mediaUrl);
const media = await getMediaAsBase64(fileKey || params.mediaUrl || params.imageUrl || "");
      mediaBase64 = media.base64;
      mediaMimetype = media.mimetype;
    } catch (err) {
      console.error("[sendWhatsAppViewOnceMedia] Erro ao converter para base64:", err);
      throw new Error(`Falha ao preparar mídia para Evolution API: ${(err as Error).message}`);
    }

    // Usar endpoint correto de mídia para view-once
    const response = await fetch(
      `${evolutionConfig.apiUrl}/message/sendMedia/${evolutionConfig.instanceName}`,
      {
        method: "POST",
        headers: {
          apikey: evolutionConfig.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          number: normalizeWhatsAppNumber(params.to),
          mediatype: params.mediaType,
          media: mediaBase64, // base64 puro
          caption: finalCaption || undefined,
          mimetype: mediaMimetype,
        }),
      }
    );

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Evolution API error: ${response.status} - ${error}`);
    }

    const result = await response.json();
    await db.insert(messages).values({
      channel: "whatsapp",
      direction: "outbound",
      content: finalCaption,
      messageId: result?.key?.id || null,
      status: "sent",
      metadata: JSON.stringify({
        mediaUrl: params.mediaUrl,
        mediaType: params.mediaType,
        caption: finalCaption,
        viewOnce: true,
      }),
    });
    return { success: true, messageId: result?.key?.id || null, to: params.to };
  }

  const { configData } = await getIntegrationConfig("whatsapp_business");
  const token = configData.accessToken;
  const phoneNumberId = configData.phoneNumberId;

  if (!token || !phoneNumberId) {
    throw new Error(
      "WhatsApp configuration missing accessToken or phoneNumberId"
    );
  }

  const body = {
    messaging_product: "whatsapp",
    to: normalizeWhatsAppNumber(params.to),
    type: params.mediaType,
    [params.mediaType]: {
      link: params.mediaUrl,
      caption: finalCaption,
      animated: false,
    },
    ephemeral: true,
  };

  const response = await fetch(
    `https://graph.facebook.com/v18.0/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`WhatsApp API error: ${response.status} - ${error}`);
  }

  const result = await response.json();

  // Also save to conversation_messages for visibility in chat
  await ingestOutboundConversationMessage({
    provider: "whatsapp",
    toNumber: params.to,
    fromUserId: params.senderId ?? 1,
    messageType: params.mediaType,
    messageText: finalCaption,
    mediaUrl: params.mediaUrl,
    mimeType: params.mediaType === "image" ? "image/jpeg" : "video/mp4",
    fileName: params.mediaUrl.split("/").pop() || "media.jpg",
    externalId: result.messages[0].id,
  });

  return {
    success: true,
    messageId: result.messages[0].id,
    to: params.to,
  };
}

/**
 * Get sent messages (for testing and admin views)
 */
export async function getSentMessages(params: {
  channel?: "whatsapp" | "instagram";
  customerId?: number;
  limit?: number;
}) {
  const db = await getDb();
  if (!db) return [];

  let query = db.select().from(messages);

  if (params.channel) {
    query = query.where(eq(messages.channel, params.channel));
  }

  if (params.customerId) {
    query = query.where(eq(messages.customerId, params.customerId));
  }

  if (params.limit) {
    query = query.limit(params.limit);
  }

  return await query;
}
/**
 * Send a reaction to a WhatsApp message (Evolution API)
 */
export async function sendReaction(params: { to: string; messageId: string; remoteJid: string; emoji: string; fromMe?: boolean }) {
  const _instName = (params as any).instanceName || await resolveInstanceName((params as any).to);
  const config = await getEvolutionConfig(_instName);
  if (!config) {
    throw new Error("Evolution API configuration not found or incomplete");
  }
  const response = await fetch(
    `${config.apiUrl}/message/sendReaction/${config.instanceName}`,
    {
      method: "POST",
      headers: { apikey: config.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        key: {
          id: params.messageId,
          remoteJid: params.remoteJid,
          fromMe: !!(params as any).fromMe,
        },
        reaction: params.emoji,
      }),
    }
  );
  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Evolution API sendReaction error: ${response.status} - ${error}`);
  }
  const result = await response.json();
  return result;
}

/**
 * Send a template message via WhatsApp Business API (Meta Official)
 * Required for messages outside 24h window
 */
export async function sendWhatsAppTemplate(params: {
  to: string;
  templateName: string;
  languageCode?: string; // default: pt_BR
  components?: Array<{
    type: "HEADER" | "BODY" | "FOOTER" | "BUTTON";
    parameters: Array<{
      type: "TEXT" | "CURRENCY" | "DATE_TIME" | "IMAGE" | "VIDEO" | "DOCUMENT";
      text?: string;
      currency?: { fallback_value: string; code: string; amount_1000: number };
      date_time?: { fallback_value: string };
      image?: { link: string };
      video?: { link: string };
      document?: { link: string; filename: string };
    }>;
  }>;
  senderId?: string | number;
  senderName?: string;
  senderPosition?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const { configData } = await getIntegrationConfig("whatsapp_business");
  const token = configData.accessToken;
  const phoneNumberId = configData.phoneNumberId;

  if (!token || !phoneNumberId) {
    throw new Error("WhatsApp Business API not configured (missing accessToken or phoneNumberId)");
  }

  const body = {
    messaging_product: "whatsapp",
    to: normalizeWhatsAppNumber(params.to),
    type: "template",
    template: {
      name: params.templateName,
      language: {
        code: params.languageCode || "pt_BR",
        policy: "deterministic",
      },
      components: params.components || [],
    },
  };

  const response = await fetch(
    `https://graph.facebook.com/v18.0/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    const error = await response.json();
    console.error("[sendWhatsAppTemplate] Meta API error:", error);
    throw new Error(`WhatsApp Template error: ${response.status} - ${error.error?.message || "Unknown error"}`);
  }

  const result = await response.json();
  const messageId = result.messages?.[0]?.id;

  // Build message text for conversation display
  let displayText = `[Template: ${params.templateName}]`;
  if (params.components) {
    const bodyComp = params.components.find(c => c.type === "BODY");
    if (bodyComp?.parameters) {
      displayText = bodyComp.parameters.map(p => p.text || "").join(" ");
    }
  }

  // Save to messages table
  await db.insert(messages).values({
    channel: "whatsapp",
    direction: "outbound",
    content: displayText,
    messageId,
    status: "sent",
    metadata: JSON.stringify({
      templateName: params.templateName,
      language: params.languageCode || "pt_BR",
      components: params.components,
    }),
  });

  // Save to conversation_messages
  await ingestOutboundConversationMessage({
    provider: "whatsapp",
    toNumber: params.to,
    fromUserId: params.senderId ?? 1,
    fromUserName: params.senderName || null,
    fromUserPosition: params.senderPosition || null,
    messageType: "template",
    messageText: displayText,
    externalId: messageId,
  });

  return { success: true, messageId, to: params.to };
}

/**
 * Download media from Meta WhatsApp Business API
 * Meta media URLs require Authorization header with access token
 */
export async function downloadMetaMedia(params: {
  mediaId: string;
  accessToken: string;
  mimeType?: string;
}): Promise<{ buffer: Buffer; mimeType: string }> {
  const url = `https://graph.facebook.com/v18.0/${params.mediaId}`;

  // First, get media URL
  const metadataResponse = await fetch(url, {
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
    },
  });

  if (!metadataResponse.ok) {
    const error = await metadataResponse.json();
    throw new Error(`Failed to get media metadata: ${metadataResponse.status} - ${error.error?.message}`);
  }

  const metadata = await metadataResponse.json();
  const mediaUrl = metadata.url;
  const mimeType = metadata.mime_type || params.mimeType || "application/octet-stream";

  if (!mediaUrl) {
    throw new Error("Media URL not found in metadata");
  }

  // Download the actual media
  const mediaResponse = await fetch(mediaUrl, {
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
    },
  });

  if (!mediaResponse.ok) {
    const error = await mediaResponse.text();
    throw new Error(`Failed to download media: ${mediaResponse.status} - ${error}`);
  }

  const arrayBuffer = await mediaResponse.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  return { buffer, mimeType };
}

/**
 * Upload media to Meta WhatsApp Business API
 * Returns media ID that can be used in template components or messages
 */
export async function uploadMediaToMeta(params: {
  buffer: Buffer;
  mimeType: string;
  accessToken: string;
  phoneNumberId: string;
}): Promise<string> {
  // Meta uses multipart/form-data for media upload
  const formData = new FormData();
  const blob = new Blob([params.buffer], { type: params.mimeType });
  formData.append("file", blob, "media");
  formData.append("messaging_product", "whatsapp");
  formData.append("type", params.mimeType.startsWith("image/") ? "image" : 
                  params.mimeType.startsWith("video/") ? "video" :
                  params.mimeType.startsWith("audio/") ? "audio" : "document");

  const response = await fetch(
    `https://graph.facebook.com/v18.0/${params.phoneNumberId}/media`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
      },
      body: formData as any,
    }
  );

  if (!response.ok) {
    const error = await response.json();
    throw new Error(`Failed to upload media to Meta: ${response.status} - ${error.error?.message}`);
  }

  const result = await response.json();
  return result.id;
}
