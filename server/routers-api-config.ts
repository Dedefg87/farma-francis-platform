import { router, adminProcedure } from "./_core/trpc";
import { z } from "zod";
import { getDb } from "./db";
import { integrationSettings } from "../drizzle/schema";
import { eq } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { validateTelegramCredentials } from "./integrations/telegram";

/**
 * Router para gerenciar configurações de APIs (WhatsApp, Instagram, etc)
 * Apenas admins podem acessar
 */
export const apiConfigRouter = router({
  /**
   * Buscar configurações de uma integração específica
   */
  get: adminProcedure
    .input(z.object({
      integrationType: z.enum(["whatsapp_business", "instagram_graph", "evolution_api", "telegram", "email"]),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });

      const [config] = await db
        .select()
        .from(integrationSettings)
        .where(eq(integrationSettings.integrationType, input.integrationType))
        .limit(1);

      if (!config) return null;

      // Parse config JSON
      const configData = typeof config.config === 'string' ? JSON.parse(config.config) : config.config;
      
      return {
        ...config,
        config: configData,
      };
    }),

  /**
   * Salvar ou atualizar configurações de uma integração
   */
  save: adminProcedure
    .input(z.object({
      integrationType: z.enum(["whatsapp_business", "instagram_graph", "evolution_api", "telegram", "email"]),
      name: z.string(),
      accessToken: z.string().optional(),
      phoneNumberId: z.string().optional(),
      businessAccountId: z.string().optional(),
      webhookUrl: z.string().optional(),
      webhookSecret: z.string().optional(),
      webhookVerifyToken: z.string().optional(),
      appSecret: z.string().optional(),
      apiUrl: z.string().optional(),
      apiKey: z.string().optional(),
      instanceName: z.string().optional(),
      botToken: z.string().optional(), // Telegram
      isActive: z.boolean().default(true),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });

      if (!ctx.user) throw new TRPCError({ code: "UNAUTHORIZED" });

      // Montar objeto de configuração
      const config = {
        accessToken: input.accessToken,
        phoneNumberId: input.phoneNumberId,
        businessAccountId: input.businessAccountId,
        webhookUrl: input.webhookUrl,
        webhookSecret: input.webhookSecret,
        webhookVerifyToken: input.webhookVerifyToken,
        appSecret: input.appSecret,
        apiUrl: input.apiUrl,
        apiKey: input.apiKey,
        instanceName: input.instanceName,
        botToken: input.botToken, // Telegram
      };

      // Verificar se já existe configuração
      const [existing] = await db
        .select()
        .from(integrationSettings)
        .where(eq(integrationSettings.integrationType, input.integrationType))
        .limit(1);

      if (existing) {
        // Atualizar existente
        await db
          .update(integrationSettings)
          .set({
            name: input.name,
            config: JSON.stringify(config),
            isActive: input.isActive,
            updatedAt: new Date(),
          })
          .where(eq(integrationSettings.id, existing.id));

        return { success: true, id: existing.id, action: "updated" };
      } else {
        // Criar novo
        const [result] = await db.insert(integrationSettings).values({
          integrationType: input.integrationType,
          name: input.name,
          config: JSON.stringify(config),
          isActive: input.isActive,
          createdBy: ctx.user.id,
          testStatus: "pending",
        }).$returningId();

        return { success: true, id: result.id, action: "created" };
      }
    }),

  /**
   * Testar conexão com a API
   */
  test: adminProcedure
    .input(z.object({
      integrationType: z.enum(["whatsapp_business", "instagram_graph", "evolution_api", "telegram"]),
      accessToken: z.string(),
      phoneNumberId: z.string().optional(),
      businessAccountId: z.string().optional(),
      apiUrl: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      try {
        if (input.integrationType === "telegram") {
          // Testar Telegram Bot API
          if (!input.accessToken) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Bot Token é obrigatório",
            });
          }

          const result = await validateTelegramCredentials({ botToken: input.accessToken });

          if (!result.valid) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Erro ao conectar: ${result.error || "Token inválido"}`,
            });
          }

          return {
            success: true,
            message: "Bot do Telegram conectado com sucesso!",
            data: {
              botUsername: result.botInfo?.username,
              botName: result.botInfo?.firstName,
              botId: result.botInfo?.id,
            },
          };
        }

        if (input.integrationType === "whatsapp_business") {
          // Testar WhatsApp Business API
          if (!input.accessToken || !input.phoneNumberId) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Access Token e Phone Number ID são obrigatórios",
            });
          }

          const response = await fetch(
            `https://graph.facebook.com/v18.0/${input.phoneNumberId}`,
            {
              headers: {
                Authorization: `Bearer ${input.accessToken}`,
              },
            }
          );

          if (!response.ok) {
            const error = await response.json();
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Erro ao conectar: ${error.error?.message || "Token inválido"}`,
            });
          }

          const data = await response.json();
          return {
            success: true,
            message: "Conexão bem-sucedida!",
            data: {
              phoneNumber: data.display_phone_number,
              verifiedName: data.verified_name,
            },
          };
        } else if (input.integrationType === "instagram_graph") {
          // Testar Instagram Graph API
          if (!input.accessToken || !input.businessAccountId) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Access Token e Business Account ID são obrigatórios",
            });
          }

          const response = await fetch(
            `https://graph.facebook.com/v18.0/${input.businessAccountId}?fields=id,name,username&access_token=${input.accessToken}`
          );

          if (!response.ok) {
            const error = await response.json();
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `Erro ao conectar: ${error.error?.message || "Token inválido"}`,
            });
          }

          const data = await response.json();
          return {
            success: true,
            message: "Conexão bem-sucedida!",
            data: {
              accountId: data.id,
              name: data.name,
              username: data.username,
            },
          };
        } else if (input.integrationType === "evolution_api") {
          // Testar Evolution API
          if (!input.apiUrl || !input.accessToken) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "API URL e API Key são obrigatórios",
            });
          }

          const response = await fetch(`${input.apiUrl}/instance/fetchInstances`, {
            headers: {
              apikey: input.accessToken,
            },
            signal: AbortSignal.timeout(12000),
          });

          if (!response.ok) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Erro ao conectar: API Key inválida ou URL incorreta",
            });
          }

          const data = await response.json();
          return {
            success: true,
            message: "Conexão bem-sucedida!",
            data: {
              instances: Array.isArray(data) ? data.length : 0,
            },
          };
        }

        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Tipo de integração não suportado",
        });
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao testar conexão: ${(error as Error).message}`,
        });
      }
    }),

/**
    * Deletar configuração
    */
  delete: adminProcedure
    .input(z.object({
      integrationType: z.enum(["whatsapp_business", "instagram_graph", "evolution_api", "telegram", "email"]),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database not available" });

      await db
        .delete(integrationSettings)
        .where(eq(integrationSettings.integrationType, input.integrationType));

      return { success: true };
    }),

  /**
   * Gerar QR Code para conectar WhatsApp via Evolution API
   */
  generateQrCode: adminProcedure
    .input(z.object({
      apiUrl: z.string(),
      apiKey: z.string(),
      instanceName: z.string(),
    }))
    .mutation(async ({ input }) => {
      try {
        const cleanApiUrl = input.apiUrl.replace(/\/$/, "");

        // First, try to create instance with QR code
        console.log("[QR Code] Creating instance with QR...");
        const createResponse = await fetch(`${cleanApiUrl}/instance/create`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: input.apiKey,
          },
          body: JSON.stringify({
            instanceName: input.instanceName,
            qr: true,
            integration: "WHATSAPP",
          }),
          signal: AbortSignal.timeout(15000),
        });

        const createText = await createResponse.text();
        console.log("[QR Code] Create response:", createText.substring(0, 500));

        // Try different endpoints to get QR code
        const endpoints = [
          `${cleanApiUrl}/instance/qrcode/${input.instanceName}`,
          `${cleanApiUrl}/instance/connect/${input.instanceName}`,
          `${cleanApiUrl}/instance/QRCode/${input.instanceName}`,
        ];

        let qrData = null;
        let workedEndpoint = null;

        for (const endpoint of endpoints) {
          console.log("[QR Code] Trying endpoint:", endpoint);
          try {
            const qrResponse = await fetch(endpoint, {
              headers: {
                apikey: input.apiKey,
              },
              signal: AbortSignal.timeout(12000),
            });

            if (qrResponse.ok) {
              const data = await qrResponse.text();
              console.log("[QR Code] Response from", endpoint, ":", data.substring(0, 500));
              
              try {
                qrData = JSON.parse(data);
                workedEndpoint = endpoint;
                break;
              } catch {
                // Maybe it's not JSON, could be base64 directly
                if (data.startsWith("data:image") || data.length > 100) {
                  qrData = { base64: data };
                  workedEndpoint = endpoint;
                  break;
                }
              }
            }
          } catch (e) {
            console.log("[QR Code] Endpoint failed:", endpoint, e);
          }
        }

        if (!qrData) {
          // Try to check if instance exists and is connected
          console.log("[QR Code] Checking instance status...");
          const statusResponse = await fetch(`${cleanApiUrl}/instance/fetchInstances`, {
            headers: {
              apikey: input.apiKey,
            },
            signal: AbortSignal.timeout(12000),
          });

          if (statusResponse.ok) {
            const instances = await statusResponse.json();
            console.log("[QR Code] Instances:", JSON.stringify(instances).substring(0, 500));
          }
        }

        console.log("[QR Code] Final qrData:", qrData);

        if (!qrData) {
          return {
            success: false,
            message: "Não foi possível gerar o QR Code. A instância pode já estar conectada ou os endpoints podem ter mudado.",
            hint: "Tente desconectar a instância manualmente no Evolution API e tente novamente.",
          };
        }

        // Try to find QR code in response
        let qrCode = qrData.base64 || qrData.qrcode || qrData.data || qrData.qr || qrData.code || qrData.pairingCode;

        if (!qrCode && qrData.instance?.qrcode) {
          qrCode = qrData.instance.qrcode;
        }

        if (!qrCode && qrData.status === "created") {
          // Instance was just created, might need to wait
          return {
            success: true,
            qrCode: null,
            message: "Instância criada! Aguarde uns segundos e tente novamente para gerar o QR Code.",
            justCreated: true,
          };
        }

        if (!qrCode) {
          return {
            success: false,
            message: "QR Code não encontrado na resposta. Verifique o status da instância.",
            debug: workedEndpoint,
          };
        }

        return {
          success: true,
          qrCode: qrCode,
          message: "QR Code gerado com sucesso! Escaneie com o WhatsApp.",
        };
      } catch (error) {
        console.error("[QR Code] Error:", error);
        if (error instanceof TRPCError) throw error;
        
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao gerar QR Code: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Desconectar instância do WhatsApp (para gerar novo QR Code)
   */
  disconnectInstance: adminProcedure
    .input(z.object({
      apiUrl: z.string(),
      apiKey: z.string(),
      instanceName: z.string(),
    }))
    .mutation(async ({ input }) => {
      try {
        const cleanApiUrl = input.apiUrl.replace(/\/$/, "");

        console.log("[QR Code] Disconnecting instance:", input.instanceName);
        
        // Delete the instance to force a new QR code
        const deleteResponse = await fetch(
          `${cleanApiUrl}/instance/delete/${input.instanceName}`,
          {
            method: "DELETE",
            headers: {
              apikey: input.apiKey,
            },
            signal: AbortSignal.timeout(15000),
          }
        );

        if (!deleteResponse.ok) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Erro ao desconectar instância. Verifique se ela existe no Evolution API.",
          });
        }

        return {
          success: true,
          message: "Instância desconectada! Agora você pode gerar um novo QR Code.",
        };
      } catch (error) {
        console.error("[QR Code] Disconnect error:", error);
        if (error instanceof TRPCError) throw error;
        
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao desconectar: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Registrar webhook na Meta (WhatsApp Business API)
   */
  registerWebhook: adminProcedure
    .input(z.object({
      accessToken: z.string(),
      phoneNumberId: z.string(),
      webhookUrl: z.string().url(),
      webhookVerifyToken: z.string(),
    }))
    .mutation(async ({ input }) => {
      try {
        const { accessToken, phoneNumberId, webhookUrl, webhookVerifyToken } = input;

        // Registrar webhook via Meta Graph API
        const response = await fetch(
          `https://graph.facebook.com/v18.0/${phoneNumberId}/webhooks`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              callback_url: webhookUrl,
              verify_token: webhookVerifyToken,
              fields: ["messages", "statuses", "contacts"],
            }),
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao registrar webhook: ${error.error?.message || "Falha desconhecida"}`,
          });
        }

        const data = await response.json();
        return {
          success: true,
          message: "Webhook registrado com sucesso na Meta!",
          data,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao registrar webhook: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Listar templates do WhatsApp Business API
   */
  getTemplates: adminProcedure
    .input(z.object({
      accessToken: z.string(),
      businessAccountId: z.string(),
    }))
    .query(async ({ input }) => {
      try {
        const { accessToken, businessAccountId } = input;

        const response = await fetch(
          `https://graph.facebook.com/v18.0/${businessAccountId}/message_templates?fields=id,name,category,language,status,components`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao buscar templates: ${error.error?.message || "Falha desconhecida"}`,
          });
        }

        const data = await response.json();
        return data.data || [];
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao buscar templates: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Criar template no WhatsApp Business API
   */
  createTemplate: adminProcedure
    .input(z.object({
      accessToken: z.string(),
      businessAccountId: z.string(),
      name: z.string().regex(/^[a-z0-9_]+$/, "Nome deve ser snake_case: apenas letras minúsculas, números e underscore"),
      category: z.enum(["MARKETING", "UTILITY", "AUTHENTICATION"]),
      language: z.string().default("pt_BR"),
      components: z.array(z.object({
        type: z.enum(["HEADER", "BODY", "FOOTER", "BUTTONS"]),
        format: z.enum(["TEXT", "IMAGE", "VIDEO", "DOCUMENT", "LOCATION"]).optional(),
        text: z.string().optional(),
        buttons: z.array(z.object({
          type: z.enum(["QUICK_REPLY", "URL", "PHONE_NUMBER", "COPY_CODE"]),
          text: z.string(),
          url: z.string().optional(),
          phone_number: z.string().optional(),
        })).optional(),
      })),
    }))
    .mutation(async ({ input }) => {
      try {
        const { accessToken, businessAccountId, ...templateData } = input;

        const response = await fetch(
          `https://graph.facebook.com/v18.0/${businessAccountId}/message_templates`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(templateData),
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao criar template: ${error.error?.message || "Falha desconhecida"}`,
          });
        }

        const data = await response.json();
        return {
          success: true,
          message: "Template criado com sucesso! Aguarde aprovação da Meta.",
          data,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao criar template: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Excluir template do WhatsApp Business API
   */
  deleteTemplate: adminProcedure
    .input(z.object({
      accessToken: z.string(),
      businessAccountId: z.string(),
      name: z.string(),
    }))
    .mutation(async ({ input }) => {
      try {
        const { accessToken, businessAccountId, name } = input;

        const response = await fetch(
          `https://graph.facebook.com/v18.0/${businessAccountId}/message_templates?name=${encodeURIComponent(name)}`,
          {
            method: "DELETE",
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao excluir template: ${error.error?.message || "Falha desconhecida"}`,
          });
        }

        return {
          success: true,
          message: "Template excluído com sucesso!",
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao excluir template: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Obter qualidade do número (Phone Quality) - Meta
   */
  getPhoneQuality: adminProcedure
    .input(z.object({
      accessToken: z.string(),
      phoneNumberId: z.string(),
    }))
    .query(async ({ input }) => {
      try {
        const { accessToken, phoneNumberId } = input;

        const response = await fetch(
          `https://graph.facebook.com/v18.0/${phoneNumberId}?fields=display_phone_number,quality_rating,verified_name`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao buscar qualidade: ${error.error?.message || "Falha desconhecida"}`,
          });
        }

        const data = await response.json();
        return {
          displayPhoneNumber: data.display_phone_number,
          qualityRating: data.quality_rating, // GREEN, YELLOW, RED
          verifiedName: data.verified_name,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao buscar qualidade: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Gerar Pairing Code Meta (alternativa ao QR Code)
   */
  generatePairingCode: adminProcedure
    .input(z.object({
      accessToken: z.string(),
      phoneNumberId: z.string(),
      phoneNumber: z.string(), // E.164 format without +, ex: 5511999999999
    }))
    .mutation(async ({ input }) => {
      try {
        const { accessToken, phoneNumberId, phoneNumber } = input;

        const response = await fetch(
          `https://graph.facebook.com/v18.0/${phoneNumberId}/pairing_code`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              phone_number: phoneNumber,
            }),
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao gerar pairing code: ${error.error?.message || "Falha desconhecida"}`,
          });
        }

        const data = await response.json();
        return {
          success: true,
          pairingCode: data.pairing_code,
          expiresIn: data.expires_in, // seconds
          message: "Pairing code gerado! Digite no WhatsApp: Dispositivos vinculados → Vincular com número de telefone",
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao gerar pairing code: ${(error as Error).message}`,
        });
      }
    }),

  // ==================== INSTAGRAM GRAPH API ====================

  /**
   * Registrar webhook no Instagram Graph API
   */
  registerInstagramWebhook: adminProcedure
    .input(z.object({
      accessToken: z.string(),
      businessAccountId: z.string(),
      webhookUrl: z.string().url(),
      webhookVerifyToken: z.string(),
    }))
    .mutation(async ({ input }) => {
      try {
        const { accessToken, businessAccountId, webhookUrl, webhookVerifyToken } = input;

        const response = await fetch(
          `https://graph.facebook.com/v18.0/${businessAccountId}/webhooks`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              callback_url: webhookUrl,
              verify_token: webhookVerifyToken,
              fields: ["messages", "messaging_postbacks", "messaging_optins", "message_deliveries", "message_reads"],
            }),
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao registrar webhook Instagram: ${error.error?.message || "Falha desconhecida"}`,
          });
        }

        const data = await response.json();
        return {
          success: true,
          message: "Webhook Instagram registrado com sucesso!",
          data,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao registrar webhook Instagram: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Obter informações da conta Instagram Business
   */
  getInstagramAccountInfo: adminProcedure
    .input(z.object({
      accessToken: z.string(),
      businessAccountId: z.string(),
    }))
    .query(async ({ input }) => {
      try {
        const { accessToken, businessAccountId } = input;

        const response = await fetch(
          `https://graph.facebook.com/v18.0/${businessAccountId}?fields=id,name,username,instagram_business_account{id,username,name,profile_picture_url,biography,followers_count,follows_count,media_count}`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao buscar info da conta: ${error.error?.message || "Falha desconhecida"}`,
          });
        }

        return await response.json();
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao buscar info da conta: ${(error as Error).message}`,
        });
      }
    }),

  // ==================== EVOLUTION API ====================

  /**
   * Gerar Pairing Code Evolution API (alternativa ao QR)
   */
  generateEvolutionPairingCode: adminProcedure
    .input(z.object({
      apiUrl: z.string(),
      apiKey: z.string(),
      instanceName: z.string(),
      phoneNumber: z.string(),
    }))
    .mutation(async ({ input }) => {
      try {
        const { apiUrl, apiKey, instanceName, phoneNumber } = input;
        const cleanApiUrl = apiUrl.replace(/\/$/, "");
        const cleanPhone = phoneNumber.replace(/\D/g, "").replace(/^55/, "");
        const fullPhone = cleanPhone.length === 10 ? `55${cleanPhone}` : cleanPhone;

        const response = await fetch(
          `${cleanApiUrl}/instance/connect/${instanceName}?number=${fullPhone}`,
          {
            method: "GET",
            headers: {
              "Content-Type": "application/json",
              apikey: apiKey,
            },
          }
        );

        if (!response.ok) {
          const errorText = await response.text();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao gerar pairing code: ${response.status} - ${errorText}`,
          });
        }

        const data = await response.json();
        const pairingCode = data?.pairingCode || data?.code;

        if (!pairingCode) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Pairing code não retornado pela Evolution API",
          });
        }

        return {
          success: true,
          pairingCode,
          instanceName,
          phoneNumber: fullPhone,
          expiresIn: 300,
          message: "Pairing code gerado! Digite no WhatsApp: Dispositivos vinculados → Vincular com número de telefone",
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao gerar pairing code Evolution: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Verificar status da instância Evolution API
   */
  getEvolutionInstanceStatus: adminProcedure
    .input(z.object({
      apiUrl: z.string(),
      apiKey: z.string(),
      instanceName: z.string(),
    }))
    .query(async ({ input }) => {
      try {
        const { apiUrl, apiKey, instanceName } = input;
        const cleanApiUrl = apiUrl.replace(/\/$/, "");

        const response = await fetch(
          `${cleanApiUrl}/instance/connectionStatus/${instanceName}`,
          {
            method: "GET",
            headers: {
              apikey: apiKey,
            },
          }
        );

        if (!response.ok) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Instância não encontrada ou erro na API",
          });
        }

        const data = await response.json();
        return {
          success: true,
          instanceName,
          connected: data?.state === "open" || data?.connected === true,
          state: data?.state || "unknown",
          data,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao verificar status: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Desconectar instância Evolution API
   */
  disconnectEvolutionInstance: adminProcedure
    .input(z.object({
      apiUrl: z.string(),
      apiKey: z.string(),
      instanceName: z.string(),
    }))
    .mutation(async ({ input }) => {
      try {
        const { apiUrl, apiKey, instanceName } = input;
        const cleanApiUrl = apiUrl.replace(/\/$/, "");

        const response = await fetch(
          `${cleanApiUrl}/instance/logout/${instanceName}`,
          {
            method: "DELETE",
            headers: {
              apikey: apiKey,
            },
          }
        );

        if (!response.ok) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Erro ao desconectar instância",
          });
        }

        return {
          success: true,
          message: "Instância desconectada! Agora você pode gerar um novo QR Code ou Pairing Code.",
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao desconectar: ${(error as Error).message}`,
        });
      }
    }),

  // ==================== TELEGRAM ====================

  /**
   * Configurar webhook do Telegram
   */
  setTelegramWebhook: adminProcedure
    .input(z.object({
      botToken: z.string(),
      webhookUrl: z.string().url(),
      secretToken: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      try {
        const { botToken, webhookUrl, secretToken } = input;

        const response = await fetch(
          `https://api.telegram.org/bot${botToken}/setWebhook`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              url: webhookUrl,
              secret_token: secretToken,
              max_connections: 40,
              allowed_updates: ["message", "callback_query", "edited_message", "channel_post"],
            }),
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao configurar webhook: ${error.description || "Falha desconhecida"}`,
          });
        }

        const data = await response.json();
        return {
          success: true,
          message: "Webhook Telegram configurado com sucesso!",
          data,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao configurar webhook: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Obter informações do webhook Telegram
   */
  getTelegramWebhookInfo: adminProcedure
    .input(z.object({
      botToken: z.string(),
    }))
    .query(async ({ input }) => {
      try {
        const { botToken } = input;

        const response = await fetch(
          `https://api.telegram.org/bot${botToken}/getWebhookInfo`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao buscar info do webhook: ${error.description || "Falha desconhecida"}`,
          });
        }

        return await response.json();
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao buscar info do webhook: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Remover webhook do Telegram
   */
  deleteTelegramWebhook: adminProcedure
    .input(z.object({
      botToken: z.string(),
    }))
    .mutation(async ({ input }) => {
      try {
        const { botToken } = input;

        const response = await fetch(
          `https://api.telegram.org/bot${botToken}/deleteWebhook`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao remover webhook: ${error.description || "Falha desconhecida"}`,
          });
        }

        const data = await response.json();
        return {
          success: true,
          message: "Webhook Telegram removido com sucesso!",
          data,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao remover webhook: ${(error as Error).message}`,
        });
      }
    }),

  /**
   * Obter informações do bot Telegram
   */
  getTelegramBotInfo: adminProcedure
    .input(z.object({
      botToken: z.string(),
    }))
    .query(async ({ input }) => {
      try {
        const { botToken } = input;

        const response = await fetch(
          `https://api.telegram.org/bot${botToken}/getMe`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
          }
        );

        if (!response.ok) {
          const error = await response.json();
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Erro ao buscar info do bot: ${error.description || "Falha desconhecida"}`,
          });
        }

        return await response.json();
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `Erro ao buscar info do bot: ${(error as Error).message}`,
        });
      }
    }),
});
