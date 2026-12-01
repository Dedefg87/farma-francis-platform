import { z } from 'zod';
import { router, protectedProcedure } from './_core/trpc';
import { getDb } from './db';
import { quickReplies } from '../drizzle/schema';
import { eq, like, or, and, desc, asc } from 'drizzle-orm';

export const quickRepliesRouter = router({
  // Listar todas as respostas rápidas
  list: protectedProcedure
    .input(
      z.object({
        search: z.string().optional(),
        category: z.string().optional(),
      }).optional()
    )
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      // filtros combinados (AND)
      const conds: unknown[] = [];
      if (input?.search) {
        conds.push(or(
          like(quickReplies.title, `%${input.search}%`),
          like(quickReplies.content, `%${input.search}%`)
        ));
      }
      if (input?.category) {
        conds.push(eq(quickReplies.category, input.category));
      }
      const where = conds.length ? and(...(conds as any)) : undefined;

      const baseCols = {
        id: quickReplies.id,
        title: quickReplies.title,
        content: quickReplies.content,
        category: quickReplies.category,
        createdBy: quickReplies.createdBy,
        createdAt: quickReplies.createdAt,
        updatedAt: quickReplies.updatedAt,
      };

      // [DRAG&DROP] ordem manual. Resiliente: se sort_order nao existir, cai pra createdAt.
      try {
        let q: any = db.select({ ...baseCols, sortOrder: quickReplies.sortOrder }).from(quickReplies);
        if (where) q = q.where(where);
        const rows = await q.orderBy(asc(quickReplies.sortOrder), desc(quickReplies.createdAt));
        return rows;
      } catch (e) {
        let q: any = db.select(baseCols).from(quickReplies);
        if (where) q = q.where(where);
        const rows = await q.orderBy(desc(quickReplies.createdAt));
        return rows.map((r: any) => ({ ...r, sortOrder: 0 }));
      }
    }),

  // [DRAG&DROP] reordenar respostas rapidas (lista completa ordenada)
  reorder: protectedProcedure
    .input(z.object({ orderedIds: z.array(z.number()) }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');
      try {
        let order = 0;
        for (const id of input.orderedIds) {
          await db.update(quickReplies).set({ sortOrder: order++ }).where(eq(quickReplies.id, id));
        }
        return { success: true };
      } catch (e) {
        // se coluna sort_order nao existir, nao quebra o uso
        console.error('[quickReplies.reorder]', (e as Error)?.message || e);
        return { success: false, error: (e as Error)?.message || 'falha ao reordenar' };
      }
    }),

  // Listar categorias disponíveis
  listCategories: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) throw new Error('Database not available');

    const categories = await db
      .selectDistinct({ category: quickReplies.category })
      .from(quickReplies)
      .where(eq(quickReplies.category, quickReplies.category));

    return categories
      .map(c => c.category)
      .filter((c): c is string => c !== null);
  }),

  // Criar nova resposta rápida
  create: protectedProcedure
    .input(
      z.object({
        title: z.string().min(1, 'Título é obrigatório'),
        content: z.string().min(1, 'Conteúdo é obrigatório'),
        category: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      const [reply] = await db
        .insert(quickReplies)
        .values({
          title: input.title,
          content: input.content,
          category: input.category || null,
          createdBy: ctx.user.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .$returningId();

      return { success: true, id: reply.id };
    }),

  // Atualizar resposta rápida
  update: protectedProcedure
    .input(
      z.object({
        id: z.number(),
        title: z.string().min(1, 'Título é obrigatório'),
        content: z.string().min(1, 'Conteúdo é obrigatório'),
        category: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      await db
        .update(quickReplies)
        .set({
          title: input.title,
          content: input.content,
          category: input.category || null,
          updatedAt: new Date(),
        })
        .where(eq(quickReplies.id, input.id));

      return { success: true };
    }),

  // Deletar resposta rápida
  delete: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      await db
        .delete(quickReplies)
        .where(eq(quickReplies.id, input.id));

      return { success: true };
    }),
});
