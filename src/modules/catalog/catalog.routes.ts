import { Router } from "express";
import { AudioStatus, Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/prisma";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware";
import { validateBody } from "../../middlewares/validate.middleware";
import { ApiError } from "../../utils/ApiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { fillAdDefaults } from "../adDefault/adDefault";
import { toAudioResponse } from "../audio/audio.mapper";
import { getCurrentListenersMap } from "../audio/listenSession.service";

const categorySchema = z.object({ name: z.string().trim().min(1).max(100) });
const seriesSchema = z.object({
  name: z.string().trim().min(1).max(200),
  categoryId: z.string().min(1),
});

async function assertCategory(id: string) {
  if (!(await prisma.category.findUnique({ where: { id } }))) {
    throw ApiError.notFound("Danh muc khong ton tai");
  }
}

async function saveCategory<T>(action: Promise<T>): Promise<T> {
  try {
    return await action;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === "P2002") throw ApiError.badRequest("Ten danh muc da ton tai");
      if (err.code === "P2025") throw ApiError.notFound("Danh muc khong ton tai");
    }
    throw err;
  }
}

// ---- Public: nguoi nghe ----
export const publicCatalogRoutes = Router();

publicCatalogRoutes.get(
  "/categories",
  asyncHandler(async (_req, res) => {
    const rows = await prisma.category.findMany({
      orderBy: { name: "asc" },
      include: { _count: { select: { series: true } } },
    });
    const data = rows.map((c) => ({ id: c.id, name: c.name, seriesCount: c._count.series }));
    res.json({ success: true, data });
  }),
);

publicCatalogRoutes.get(
  "/categories/:id",
  asyncHandler(async (req, res) => {
    const c = await prisma.category.findUnique({
      where: { id: req.params.id },
      include: {
        series: {
          orderBy: { createdAt: "desc" },
          include: {
            _count: { select: { audios: { where: { status: AudioStatus.READY } } } },
          },
        },
      },
    });
    if (!c) throw ApiError.notFound("Danh muc khong ton tai");
    const series = c.series.map((s) => ({ id: s.id, name: s.name, audioCount: s._count.audios }));
    res.json({ success: true, data: { id: c.id, name: c.name, series } });
  }),
);

publicCatalogRoutes.get(
  "/series/:id",
  asyncHandler(async (req, res) => {
    const s = await prisma.series.findUnique({
      where: { id: req.params.id },
      include: {
        category: true,
        audios: { where: { status: AudioStatus.READY }, orderBy: { createdAt: "asc" } },
      },
    });
    if (!s) throw ApiError.notFound("Seri khong ton tai");
    const listeners = await getCurrentListenersMap(s.audios.map((a) => a.id));
    res.json({
      success: true,
      data: {
        id: s.id,
        name: s.name,
        category: { id: s.category.id, name: s.category.name },
        audios: (await fillAdDefaults(s.audios)).map((a) =>
          toAudioResponse(a, undefined, listeners.get(a.id) ?? 0),
        ),
      },
    });
  }),
);

// ---- Danh muc: chi SUPER_ADMIN ----
export const categoryRoutes = Router();
categoryRoutes.use(requireAuth, requireRole(Role.SUPER_ADMIN));

categoryRoutes.post(
  "/",
  validateBody(categorySchema),
  asyncHandler(async (req, res) => {
    const data = await saveCategory(prisma.category.create({ data: { name: req.body.name } }));
    res.status(201).json({ success: true, data });
  }),
);

categoryRoutes.put(
  "/:id",
  validateBody(categorySchema),
  asyncHandler(async (req, res) => {
    const data = await saveCategory(
      prisma.category.update({ where: { id: req.params.id }, data: { name: req.body.name } }),
    );
    res.json({ success: true, data });
  }),
);

categoryRoutes.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const used = await prisma.series.count({ where: { categoryId: req.params.id } });
    if (used > 0) {
      throw ApiError.badRequest("Danh muc dang co seri, hay chuyen hoac xoa seri truoc");
    }
    await saveCategory(prisma.category.delete({ where: { id: req.params.id } }));
    res.json({ success: true, data: { id: req.params.id } });
  }),
);

// ---- Seri: ADMIN (seri cua minh) + SUPER_ADMIN (tat ca) ----
export const seriesRoutes = Router();
seriesRoutes.use(requireAuth, requireRole(Role.ADMIN, Role.SUPER_ADMIN));

async function assertOwnSeries(id: string, account: { accountId: string; role: Role }) {
  const s = await prisma.series.findUnique({ where: { id } });
  if (!s) throw ApiError.notFound("Seri khong ton tai");
  if (account.role !== Role.SUPER_ADMIN && s.ownerId !== account.accountId) {
    throw new ApiError(403, "Ban khong co quyen voi seri nay", "FORBIDDEN");
  }
}

seriesRoutes.get(
  "/",
  asyncHandler(async (req, res) => {
    const account = req.account!;
    const rows = await prisma.series.findMany({
      where: account.role === Role.SUPER_ADMIN ? {} : { ownerId: account.accountId },
      orderBy: { createdAt: "desc" },
      include: { category: true, _count: { select: { audios: true } } },
    });
    const data = rows.map((s) => ({
      id: s.id,
      name: s.name,
      categoryId: s.categoryId,
      categoryName: s.category.name,
      audioCount: s._count.audios,
    }));
    res.json({ success: true, data });
  }),
);

seriesRoutes.post(
  "/",
  validateBody(seriesSchema),
  asyncHandler(async (req, res) => {
    await assertCategory(req.body.categoryId);
    const data = await prisma.series.create({
      data: {
        name: req.body.name,
        categoryId: req.body.categoryId,
        ownerId: req.account!.accountId,
      },
    });
    res.status(201).json({ success: true, data });
  }),
);

seriesRoutes.put(
  "/:id",
  validateBody(seriesSchema),
  asyncHandler(async (req, res) => {
    await assertOwnSeries(req.params.id, req.account!);
    await assertCategory(req.body.categoryId);
    const data = await prisma.series.update({
      where: { id: req.params.id },
      data: { name: req.body.name, categoryId: req.body.categoryId },
    });
    res.json({ success: true, data });
  }),
);

seriesRoutes.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    await assertOwnSeries(req.params.id, req.account!);
    await prisma.series.delete({ where: { id: req.params.id } });
    res.json({ success: true, data: { id: req.params.id } });
  }),
);
