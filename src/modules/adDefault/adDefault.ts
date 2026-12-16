import { Role } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware";
import { validateBody } from "../../middlewares/validate.middleware";
import { asyncHandler } from "../../utils/asyncHandler";

// Chi dung cho API nguoi nghe: audio khong co link rieng thi lay link mac dinh
// cua tai khoan dang truyen, sau do moi toi link cua he thong.
// Trang admin KHONG dung ham nay, neu khong bam Luu se ghi link mac dinh vao audio.
export async function fillAdDefaults<
  T extends { ownerId: string; adLinkUrl: string | null; adImageUrl: string | null },
>(audios: T[]): Promise<T[]> {
  const accounts = await prisma.account.findMany({
    where: { id: { in: [...new Set(audios.map((a) => a.ownerId))] } },
    select: { id: true, defaultAdLinkUrl: true, defaultAdImageUrl: true },
  });
  const byId = new Map(accounts.map((a) => [a.id, a]));

  return audios.map((audio) => {
    // Audio co link rieng thi khong muon anh mac dinh (anh cua san pham khac)
    if (audio.adLinkUrl) return audio;
    const account = byId.get(audio.ownerId);
    return {
      ...audio,
      adLinkUrl: account?.defaultAdLinkUrl ?? env.adLinkUrl,
      adImageUrl: audio.adImageUrl ?? account?.defaultAdImageUrl ?? null,
    };
  });
}

const httpsOrEmpty = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => v === "" || /^https:\/\/\S+$/.test(v), "Phai la link https://");

const schema = z.object({
  adLinkUrl: httpsOrEmpty(500),
  adImageUrl: httpsOrEmpty(1000),
});

// Moi tai khoan chi xem/sua link mac dinh cua chinh minh
export const adDefaultRoutes = Router();
adDefaultRoutes.use(requireAuth, requireRole(Role.ADMIN, Role.SUPER_ADMIN));

adDefaultRoutes.get(
  "/",
  asyncHandler(async (req, res) => {
    const a = await prisma.account.findUnique({ where: { id: req.account!.accountId } });
    res.json({
      success: true,
      data: { adLinkUrl: a?.defaultAdLinkUrl ?? "", adImageUrl: a?.defaultAdImageUrl ?? "" },
    });
  }),
);

adDefaultRoutes.put(
  "/",
  validateBody(schema),
  asyncHandler(async (req, res) => {
    await prisma.account.update({
      where: { id: req.account!.accountId },
      data: {
        defaultAdLinkUrl: req.body.adLinkUrl || null,
        defaultAdImageUrl: req.body.adImageUrl || null,
      },
    });
    res.json({ success: true, data: req.body });
  }),
);
