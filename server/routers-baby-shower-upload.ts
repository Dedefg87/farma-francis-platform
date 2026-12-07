import { protectedProcedure, router } from "./_core/trpc";
import { uploadToR2 } from "./r2-client.js";
import { z } from "zod";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const allowedMimeTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function safeFilename(value: string): string {
  return (
    value
      .replace(/\.[^.]+$/, "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9-_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "imagem"
  );
}

function extensionFor(mimeType: string): string {
  if (mimeType === "image/png") return ".png";
  if (mimeType === "image/webp") return ".webp";
  if (mimeType === "image/gif") return ".gif";
  return ".jpg";
}

export const babyShowerUploadRouter = router({
  uploadImage: protectedProcedure
    .input(
      z.object({
        image: z.string().max(8_000_000),
        filename: z.string().max(255).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const match =
        /^data:(image\/[a-zA-Z0-9.+-]+);base64,([a-zA-Z0-9+/=\s]+)$/.exec(
          input.image
        );
      if (!match)
        throw new Error("Imagem inválida. Envie PNG, JPG, WEBP ou GIF.");

      const mimeType = match[1].toLowerCase();
      if (!allowedMimeTypes.has(mimeType)) {
        throw new Error(
          "Tipo de imagem não permitido. Use PNG, JPG, WEBP ou GIF."
        );
      }

      const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
      if (buffer.length === 0) throw new Error("Arquivo de imagem vazio");
      if (buffer.length > MAX_IMAGE_BYTES)
        throw new Error("Imagem muito grande. Máximo 5MB.");

      const stem = safeFilename(input.filename || "imagem");
      const key = `baby-shower/${Date.now()}-${stem}${extensionFor(mimeType)}`;
      const result = await uploadToR2(buffer, key, mimeType);
      return { success: true, url: result.url };
    }),
});
