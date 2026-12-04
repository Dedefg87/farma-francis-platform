import { z } from "zod";
import { eq, desc, and, or, isNull, sql } from "drizzle-orm";
import { protectedProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { internalMessages } from "../drizzle/schema";
import { sseManager, EVENTS } from "./_core/sse";

/**
 * Router: Mensagens Internas (sussurros do Admin para Agentes)
 * 
 * O Admin NÃO envia mensagens ao cliente — ele escreve mensagens internas
 * que aparecem apenas para os agentes daquela conversa.
 * Exemplo: sugestão de venda, orientação, alerta.
 */
export const internalMessagesRouter = router({
  /**
   * Lista mensagens internas de uma conversa.
   * Admin vê todas. Agente vê apenas as dirigidas a ele.
   */
  list: protectedProcedure
    .input(z.object({
      conversation_id: z.number(),
    }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const { conversation_id } = input;
      const userId = ctx.user?.id;
      const isAdmin = ctx.user?.role === "admin";

      try {
        // Buscar mensagens internas da conversa
        const [rows] = await db.execute(
          `SELECT 
            im.id,
            im.conversation_id,
            im.sender_id,
            im.recipient_id,
            im.content,
            im.read_at,
            im.created_at,
            sender.name as sender_name
          FROM internal_messages im
          LEFT JOIN users sender ON im.sender_id = sender.id
          WHERE im.conversation_id = ?
          ORDER BY im.created_at ASC`,
          [conversation_id]
        );

        if (!Array.isArray(rows)) return [];

        // Agente só vê mensagens endereçadas a ele; Admin vê todas
        const filtered = isAdmin
          ? rows
          : rows.filter((r: unknown) => String(r.recipient_id) === String(userId));

        return filtered.map((r: unknown) => ({
          id: String(r.id),
          conversationId: String(r.conversation_id),
          senderId: String(r.sender_id),
          recipientId: String(r.recipient_id),
          senderName: r.sender_name || "Admin",
          content: r.content,
          readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
          createdAt: new Date(r.created_at).toISOString(),
        }));
      } catch (err: unknown) {
        console.error("[internalMessages.list] Error:", err.message);
        return [];
      }
    }),

  /**
   * Conta mensagens internas nao lidas do usuario logado, agrupadas por conversa.
   * Usado para sinalizar na lista de conversas do atendente que existe um
   * "sussurro" do admin esperando leitura.
   */
  unreadByConversation: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error("Database not available");

    const userId = ctx.user?.id;
    if (!userId) return [];

    try {
      const rows = await db
        .select({
          conversationId: internalMessages.conversationId,
          count: sql<number>`COUNT(*)`,
        })
        .from(internalMessages)
        .where(
          and(
            eq(internalMessages.recipientId, Number(userId)),
            isNull(internalMessages.readAt)
          )
        )
        .groupBy(internalMessages.conversationId);

      return rows.map(row => ({
        conversationId: String(row.conversationId),
        count: Number(row.count) || 0,
      }));
    } catch (err: unknown) {
      const anyErr = err as any;
      console.error(
        "[internalMessages.unreadByConversation] Error:",
        anyErr?.message
      );
      return [];
    }
  }),

  /**
   * Envia uma mensagem interna (sussurro) do Admin para o agente da conversa.
   * Apenas Admin pode enviar. Agente não precisa dessa funcionalidade.
   */
  send: protectedProcedure
    .input(z.object({
      conversation_id: z.number(),
      recipient_id: z.number(),
      content: z.string().min(1).max(2000),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const userId = ctx.user?.id;
      if (!userId) throw new Error("Usuário não autenticado");

      // Apenas Admin pode enviar mensagens internas
      if (ctx.user?.role !== "admin") {
        throw new Error("Apenas administradores podem enviar mensagens internas");
      }

      const { conversation_id, recipient_id, content } = input;

      try {
        const insertResult = await db.insert(internalMessages).values({
          conversationId: Number(conversation_id),
          senderId: Number(userId),
          recipientId: recipient_id,
          content,
        });

        const rawId = Array.isArray(insertResult)
          ? insertResult[0]?.insertId
          : (insertResult as any)?.insertId ??
            (insertResult as any)?.lastInsertRowid;
        const insertId = Number(rawId) || 0;
        const senderName =
          ctx.user?.displayName || ctx.user?.name || "Administrador";
        const createdAt = new Date();

        // Avisa o atendente em tempo real (SSE) para que o sussurro apareca
        // imediatamente na tela dele, sem precisar recarregar a pagina.
        try {
          sseManager.emitToUser(String(recipient_id), {
            type: EVENTS.INTERNAL_MESSAGE,
            data: {
              id: String(insertId),
              conversationId: String(conversation_id),
              senderId: String(userId),
              senderName,
              content,
              createdAt: createdAt.toISOString(),
            },
            timestamp: Date.now(),
          });
        } catch (sseErr) {
          console.warn(
            "[internalMessages.send] SSE emit failed:",
            (sseErr as any)?.message
          );
        }

        return {
          id: String(insertId),
          conversationId: String(conversation_id),
          senderId: String(userId),
          recipientId: String(recipient_id),
          senderName,
          content,
          createdAt: createdAt.toISOString(),
        };
      } catch (err: unknown) {
        const anyErr = err as any;
        console.error(
          "[internalMessages.send] Error:",
          anyErr?.message,
          "| cause:",
          anyErr?.cause?.message || anyErr?.code || ""
        );
        throw new Error("Erro ao enviar mensagem interna");
      }
    }),

  /**
   * Marca mensagens internas como lidas pelo agente.
   */
  markRead: protectedProcedure
    .input(z.object({
      conversation_id: z.number(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("Database not available");

      const userId = ctx.user?.id;
      if (!userId) throw new Error("Usuário não autenticado");

      const { conversation_id } = input;

      try {
        await db
          .update(internalMessages)
          .set({ readAt: new Date() })
          .where(
            and(
              eq(internalMessages.conversationId, conversation_id),
              eq(internalMessages.recipientId, Number(userId)),
              isNull(internalMessages.readAt)
            )
          );

        return { success: true };
      } catch (err: unknown) {
        const anyErr = err as any;
        console.error(
          "[internalMessages.markRead] Error:",
          anyErr?.message,
          "| cause:",
          anyErr?.cause?.message || anyErr?.code || ""
        );
        throw new Error("Erro ao marcar como lido");
      }
    }),
});
