import { Router } from "express";
import { eq } from "drizzle-orm";
import { getDb } from "../../db.js";
import { babyShowerPurchases } from "../../../drizzle/schema.js";
import { babyShowerRouter } from "../../routers-baby-shower.js";

export const babyShowerPublicRouter = Router();

function confirmationPage(
  title: string,
  message: string,
  success: boolean
): string {
  const accent = success ? "#059669" : "#dc2626";
  return `<!DOCTYPE html>
    <html lang="pt-BR">
      <head>
        <title>${title}</title>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          body { font-family: Arial, sans-serif; background: #f8fafc; color: #0f172a; padding: 32px; text-align: center; }
          .card { max-width: 480px; margin: 10vh auto; background: #fff; border-radius: 16px; padding: 36px; box-shadow: 0 12px 35px rgba(15,23,42,.08); }
          h1 { color: ${accent}; font-size: 24px; margin-top: 0; }
          p { color: #475569; line-height: 1.6; }
          a { color: #7B68EE; text-decoration: none; font-weight: 600; }
        </style>
      </head>
      <body><div class="card"><h1>${title}</h1><p>${message}</p><p><a href="/">Voltar ao início</a></p></div></body>
    </html>`;
}

/**
 * GET /api/confirm-payment/:token
 * Confirma uma compra pendente com token secreto único.
 * Público por design; não expõe dados da compra nem permite alteração arbitrária.
 */
babyShowerPublicRouter.get("/confirm-payment/:token", async (req, res) => {
  const token = String(req.params.token || "").trim();
  if (!token || token.length > 128) {
    return res.status(400).json({ error: "Token inválido" });
  }

  try {
    const db = await getDb();
    if (!db) return res.status(500).json({ error: "Database unavailable" });

    const [purchase] = await db
      .select()
      .from(babyShowerPurchases)
      .where(eq(babyShowerPurchases.confirmationToken, token))
      .limit(1);

    if (!purchase) {
      if (req.headers.accept?.includes("text/html")) {
        return res
          .status(404)
          .send(
            confirmationPage(
              "Token inválido",
              "Este link não existe ou expirou.",
              false
            )
          );
      }
      return res.status(404).json({ error: "Token inválido ou expirado" });
    }

    const alreadyPaid = purchase.paymentStatus === "paid";
    if (!alreadyPaid) {
      if (purchase.paymentStatus !== "pending") {
        throw new Error("Esta compra não está aguardando pagamento");
      }

      const caller = babyShowerRouter.createCaller({
        user: { id: 0, role: "user", name: "Confirmação por link" },
      } as any);
      await caller.confirmPayment({
        purchaseId: purchase.id,
        paymentStatus: "paid",
        paymentMethod: "confirmation_link",
        paymentReference: token,
      });
    }

    if (req.headers.accept?.includes("text/html")) {
      return res.send(
        confirmationPage(
          alreadyPaid ? "Pagamento já confirmado" : "Pagamento confirmado!",
          alreadyPaid
            ? "Esta compra já havia sido confirmada."
            : "Seu presente foi registrado e os responsáveis foram avisados.",
          true
        )
      );
    }

    return res.json({
      success: true,
      alreadyPaid,
      message: alreadyPaid
        ? "Pagamento já confirmado anteriormente"
        : "Pagamento confirmado com sucesso",
    });
  } catch (err) {
    console.error("[Public Confirm] Erro ao confirmar pagamento:", err);
    const message =
      err instanceof Error ? err.message : "Erro ao confirmar pagamento";
    if (req.headers.accept?.includes("text/html")) {
      return res
        .status(500)
        .send(confirmationPage("Não foi possível confirmar", message, false));
    }
    return res.status(500).json({ error: message });
  }
});
