import { createHash } from "crypto";
import { Request, Router } from "express";
import { AudioStatus, Role } from "@prisma/client";
import { z } from "zod";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware";
import { validateBody } from "../../middlewares/validate.middleware";
import { ApiError } from "../../utils/ApiError";
import { asyncHandler } from "../../utils/asyncHandler";

const COOLDOWN_MS = 30 * 1000; // 1 binh luan / 30 giay
const MAX_PER_HOUR = 8; // toi da 8 binh luan / gio / nguoi
const MAX_PER_DAY = 30;
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const LINK_PATTERN = /(https?:\/\/|www\.|[a-z0-9-]+\.(com|net|vn|org|info|xyz|site|shop|top|cc|ly|me)\b)/i;

const createSchema = z.object({
  name: z.string().trim().min(1, "Hãy nhập tên").max(30, "Tên tối đa 30 ký tự"),
  content: z.string().trim().min(2, "Bình luận quá ngắn").max(500, "Bình luận tối đa 500 ký tự"),
  // Truong an (honeypot): nguoi that khong dien, bot thuong tu dien
  website: z.string().optional(),
  parentId: z.string().max(64).optional(),
});

function hashIp(req: Request): string {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  return createHash("sha256").update(`${ip}|${env.jwtSecret}`).digest("hex");
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

// ---- Public: nguoi nghe ----
export const publicCommentRoutes = Router();

publicCommentRoutes.get(
  "/audios/:id/comments",
  asyncHandler(async (req, res) => {
    const rows = await prisma.comment.findMany({
      where: { audioId: req.params.id },
      orderBy: { createdAt: "desc" },
      take: 300,
      select: { id: true, authorName: true, content: true, createdAt: true, parentId: true, isAdmin: true },
    });
    res.json({ success: true, data: rows });
  }),
);

publicCommentRoutes.post(
  "/audios/:id/comments",
  validateBody(createSchema),
  asyncHandler(async (req, res) => {
    const { name, content, website, parentId } = req.body as z.infer<typeof createSchema>;

    // Bot dien o an -> gia vo thanh cong, khong luu
    if (website) {
      res.status(201).json({ success: true, data: null });
      return;
    }

    const audio = await prisma.audio.findUnique({
      where: { id: req.params.id },
      select: { id: true, ownerId: true, status: true },
    });
    if (!audio || audio.status !== AudioStatus.READY) {
      throw ApiError.notFound("Audio khong ton tai");
    }

    // Tra loi: chi 1 cap, tra loi mot reply thi gan vao binh luan goc
    let rootParentId: string | null = null;
    if (parentId) {
      const parent = await prisma.comment.findUnique({
        where: { id: parentId },
        select: { id: true, audioId: true, parentId: true },
      });
      if (!parent || parent.audioId !== audio.id) {
        throw ApiError.notFound("Bình luận cần trả lời không tồn tại");
      }
      rootParentId = parent.parentId ?? parent.id;
    }

    const ipHash = hashIp(req);

    const banned = await prisma.commentBan.findUnique({
      where: { ownerId_ipHash: { ownerId: audio.ownerId, ipHash } },
    });
    if (banned) throw ApiError.forbidden("Bạn không thể bình luận trong truyện này");

    if (LINK_PATTERN.test(content) || LINK_PATTERN.test(name)) {
      throw ApiError.badRequest("Không được đưa link vào bình luận");
    }

    const now = Date.now();
    const [last, hourCount, dayCount, duplicate] = await Promise.all([
      prisma.comment.findFirst({
        where: { ipHash },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      prisma.comment.count({ where: { ipHash, createdAt: { gte: new Date(now - 3600_000) } } }),
      prisma.comment.count({ where: { ipHash, createdAt: { gte: new Date(now - 86400_000) } } }),
      prisma.comment.findMany({
        where: { ipHash, createdAt: { gte: new Date(now - DUPLICATE_WINDOW_MS) } },
        select: { content: true },
      }),
    ]);

    if (last && now - last.createdAt.getTime() < COOLDOWN_MS) {
      const wait = Math.ceil((COOLDOWN_MS - (now - last.createdAt.getTime())) / 1000);
      throw new ApiError(429, `Bạn bình luận quá nhanh, vui lòng đợi ${wait} giây`);
    }
    if (hourCount >= MAX_PER_HOUR || dayCount >= MAX_PER_DAY) {
      throw new ApiError(429, "Bạn đã bình luận quá nhiều, vui lòng quay lại sau");
    }
    const norm = normalize(content);
    if (duplicate.some((d) => normalize(d.content) === norm)) {
      throw ApiError.badRequest("Bạn vừa gửi nội dung này rồi");
    }

    const created = await prisma.comment.create({
      data: { audioId: audio.id, authorName: name, content, ipHash, parentId: rootParentId },
      select: { id: true, authorName: true, content: true, createdAt: true, parentId: true },
    });
    res.status(201).json({ success: true, data: created });
  }),
);

// ---- Admin: quan ly binh luan trong truyen cua minh ----
export const commentRoutes = Router();
commentRoutes.use(requireAuth, requireRole(Role.ADMIN, Role.SUPER_ADMIN));

commentRoutes.get(
  "/",
  asyncHandler(async (req, res) => {
    const isSuper = req.account!.role === Role.SUPER_ADMIN;
    const rows = await prisma.comment.findMany({
      where: isSuper ? {} : { audio: { ownerId: req.account!.accountId } },
      orderBy: { createdAt: "desc" },
      take: 300,
      include: { audio: { select: { id: true, title: true } } },
    });
    const data = rows.map((c) => ({
      id: c.id,
      authorName: c.authorName,
      content: c.content,
      createdAt: c.createdAt,
      audioId: c.audio.id,
      audioTitle: c.audio.title,
      // ma rut gon de admin nhan ra cung 1 nguoi, khong lo IP that
      commenterId: c.ipHash.slice(0, 8),
      isReply: c.parentId !== null,
      isAdmin: c.isAdmin,
    }));
    res.json({ success: true, data });
  }),
);

async function loadOwned(req: Request, id: string) {
  const c = await prisma.comment.findUnique({
    where: { id },
    include: { audio: { select: { ownerId: true } } },
  });
  if (!c) throw ApiError.notFound("Binh luan khong ton tai");
  if (req.account!.role !== Role.SUPER_ADMIN && c.audio.ownerId !== req.account!.accountId) {
    throw ApiError.forbidden("Ban khong co quyen voi binh luan nay");
  }
  return c;
}

commentRoutes.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    const c = await loadOwned(req, req.params.id);
    await prisma.comment.delete({ where: { id: c.id } });
    res.json({ success: true, data: null });
  }),
);

// Admin tra loi: khong gioi han thoi gian/so luong, luon gan nhan Admin
const adminReplySchema = z.object({
  content: z.string().trim().min(1, "Nội dung trống").max(1000, "Tối đa 1000 ký tự"),
});

commentRoutes.post(
  "/:id/reply",
  validateBody(adminReplySchema),
  asyncHandler(async (req, res) => {
    const target = await loadOwned(req, req.params.id);
    const account = await prisma.account.findUnique({
      where: { id: req.account!.accountId },
      select: { id: true, name: true },
    });
    if (!account) throw ApiError.unauthorized();

    const created = await prisma.comment.create({
      data: {
        audioId: target.audioId,
        authorName: account.name.slice(0, 50),
        content: (req.body as z.infer<typeof adminReplySchema>).content,
        // khong lien quan IP that: dung ma co dinh theo tai khoan admin
        ipHash: createHash("sha256").update(`admin|${account.id}`).digest("hex"),
        isAdmin: true,
        parentId: target.parentId ?? target.id,
      },
      select: { id: true, authorName: true, content: true, createdAt: true, parentId: true, isAdmin: true },
    });
    res.status(201).json({ success: true, data: created });
  }),
);

// Chan nguoi nay binh luan trong truyen cua chu truyen + xoa binh luan cu cua ho
commentRoutes.post(
  "/:id/block",
  asyncHandler(async (req, res) => {
    const c = await loadOwned(req, req.params.id);
    if (c.isAdmin) throw ApiError.badRequest("Khong the chan binh luan cua admin");
    const ownerId = c.audio.ownerId;
    await prisma.commentBan.upsert({
      where: { ownerId_ipHash: { ownerId, ipHash: c.ipHash } },
      create: { ownerId, ipHash: c.ipHash },
      update: {},
    });
    await prisma.comment.deleteMany({
      where: { ipHash: c.ipHash, audio: { ownerId } },
    });
    res.json({ success: true, data: null });
  }),
);
