import { createHash, randomInt } from "crypto";
import { Request, Router } from "express";
import { LicenseKey, Role } from "@prisma/client";
import { z } from "zod";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware";
import { validateBody } from "../../middlewares/validate.middleware";
import { ApiError } from "../../utils/ApiError";
import { asyncHandler } from "../../utils/asyncHandler";

const DAY_MS = 86_400_000;
const MAX_DAYS = 36_500;
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // bo chu de nhin nham: I L O 0 1

function newCode(): string {
  const part = () =>
    Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  return `LIXI-${part()}-${part()}-${part()}`;
}

// ---- Ky RSA PKCS#1 v1.5 + SHA-256: phan mem chi tin cau tra loi co chu ky dung ----
const [keyN, keyD] = /^[0-9a-f]+\.[0-9a-f]+$/i.test(env.lixiSignKey.trim())
  ? env.lixiSignKey.trim().split(".").map((x) => BigInt(`0x${x}`))
  : [BigInt(0), BigInt(0)];

function powMod(base: bigint, exp: bigint, mod: bigint): bigint {
  const one = BigInt(1);
  let result = one;
  let b = base % mod;
  for (let e = exp; e > BigInt(0); e >>= one) {
    if (e & one) result = (result * b) % mod;
    b = (b * b) % mod;
  }
  return result;
}

function sign(data: Buffer): string {
  const size = Math.ceil(keyN.toString(2).length / 8);
  const tail = Buffer.concat([
    Buffer.from("3031300d060960864801650304020105000420", "hex"),
    createHash("sha256").update(data).digest(),
  ]);
  const block = Buffer.concat([
    Buffer.from([0, 1]),
    Buffer.alloc(size - tail.length - 3, 0xff),
    Buffer.from([0]),
    tail,
  ]);
  const signed = powMod(BigInt(`0x${block.toString("hex")}`), keyD, keyN);
  return Buffer.from(signed.toString(16).padStart(size * 2, "0"), "hex").toString("base64");
}

// ---- Chan do ma: qua 15 ma sai / 10 phut / IP thi phai cho ----
const WRONG_WINDOW_MS = 10 * 60 * 1000;
const MAX_WRONG = 15;
const wrongTries = new Map<string, number[]>();

function recentWrong(req: Request): number[] {
  const since = Date.now() - WRONG_WINDOW_MS;
  return (wrongTries.get(req.ip ?? "?") ?? []).filter((t) => t > since);
}

function noteWrong(req: Request): void {
  if (wrongTries.size > 20_000) wrongTries.clear();
  wrongTries.set(req.ip ?? "?", [...recentWrong(req), Date.now()]);
}

// ---- Phan mem goi: kiem tra ma, ma chua gan may thi gan vao may nay ----
export const licenseCheckRoutes = Router();

const checkSchema = z.object({
  ma: z.string().max(60),
  may: z.string().regex(/^[0-9a-f]{64}$/),
  so: z.string().regex(/^[0-9a-f]{32}$/),
});

licenseCheckRoutes.post(
  "/kiem-tra",
  validateBody(checkSchema),
  asyncHandler(async (req, res) => {
    if (!keyN) throw new ApiError(503, "Server chưa đặt biến LIXI_KY");
    if (recentWrong(req).length >= MAX_WRONG) {
      throw new ApiError(429, "Thử sai quá nhiều lần, chờ ít phút rồi thử lại");
    }
    const { may, so } = req.body as z.infer<typeof checkSchema>;
    const code = (req.body as z.infer<typeof checkSchema>).ma.trim().toUpperCase();
    const now = new Date();
    let key: LicenseKey | null = await prisma.licenseKey.findUnique({ where: { code } });
    let reason = "";

    if (!key) {
      noteWrong(req);
      reason = "Mã không đúng";
    } else if (key.locked) {
      reason = "Mã này đã bị khóa";
    } else {
      if (!key.machineId) {
        // dieu kien machineId = null nam trong cau lenh: hai may nhap cung luc chi mot may duoc
        await prisma.licenseKey.updateMany({
          where: { id: key.id, machineId: null },
          data: {
            machineId: may,
            ...(key.activatedAt
              ? {}
              : {
                  activatedAt: now,
                  expiresAt: key.days ? new Date(now.getTime() + key.days * DAY_MS) : null,
                }),
          },
        });
        key = await prisma.licenseKey.findUnique({ where: { code } });
      }
      if (!key || key.machineId !== may) reason = "Mã này đã dùng trên máy khác";
      else if (key.expiresAt && key.expiresAt < now) reason = "Mã đã hết hạn";
      else {
        await prisma.licenseKey.updateMany({ where: { id: key.id }, data: { lastSeenAt: now } });
      }
    }

    const body = Buffer.from(
      JSON.stringify({
        ok: !reason,
        ly_do: reason,
        ma: code,
        may,
        so,
        luc: Math.floor(now.getTime() / 1000),
        het_han: key?.expiresAt ? Math.floor(key.expiresAt.getTime() / 1000) : null,
      }),
    );
    res.json({ d: body.toString("base64"), k: sign(body) });
  }),
);

// ---- Quan ly ma: chi SUPER_ADMIN ----
export const licenseRoutes = Router();
licenseRoutes.use(requireAuth, requireRole(Role.SUPER_ADMIN));

licenseRoutes.get(
  "/",
  asyncHandler(async (_req, res) => {
    const rows = await prisma.licenseKey.findMany({ orderBy: [{ createdAt: "desc" }, { code: "asc" }] });
    const keys = rows.map(({ machineId, ...k }) => ({ ...k, hasMachine: machineId !== null }));
    res.json({ success: true, data: { ready: keyN !== BigInt(0), now: new Date(), keys } });
  }),
);

const createSchema = z.object({
  count: z.number().int().min(1).max(200),
  days: z.number().int().min(0).max(MAX_DAYS),
  note: z.string().trim().max(200).default(""),
});

licenseRoutes.post(
  "/",
  validateBody(createSchema),
  asyncHandler(async (req, res) => {
    const { count, days, note } = req.body as z.infer<typeof createSchema>;
    const codes = Array.from({ length: count }, newCode);
    await prisma.licenseKey.createMany({ data: codes.map((code) => ({ code, days, note })) });
    res.status(201).json({ success: true, data: { codes } });
  }),
);

const changeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lock") }),
  z.object({ action: z.literal("unlock") }),
  z.object({ action: z.literal("release") }),
  z.object({ action: z.literal("note"), note: z.string().trim().max(200) }),
  // days = 0: thanh vinh vien
  z.object({ action: z.literal("extend"), days: z.number().int().min(0).max(MAX_DAYS) }),
]);

licenseRoutes.patch(
  "/:id",
  validateBody(changeSchema),
  asyncHandler(async (req, res) => {
    const key = await prisma.licenseKey.findUnique({ where: { id: req.params.id } });
    if (!key) throw ApiError.notFound("Không có mã này");
    const c = req.body as z.infer<typeof changeSchema>;
    const where = { id: key.id };

    if (c.action === "lock" || c.action === "unlock") {
      await prisma.licenseKey.update({ where, data: { locked: c.action === "lock" } });
    } else if (c.action === "release") {
      // khach doi may: giu nguyen han dung
      await prisma.licenseKey.update({ where, data: { machineId: null } });
    } else if (c.action === "note") {
      await prisma.licenseKey.update({ where, data: { note: c.note } });
    } else if (c.days === 0) {
      await prisma.licenseKey.update({ where, data: { days: 0, expiresAt: null } });
    } else if (key.activatedAt) {
      // cong tu han cu; da het han hoac dang vinh vien thi tinh tu hom nay
      const from = Math.max(key.expiresAt?.getTime() ?? 0, Date.now());
      await prisma.licenseKey.update({
        where,
        data: { days: key.days || c.days, expiresAt: new Date(from + c.days * DAY_MS) },
      });
    } else {
      await prisma.licenseKey.update({ where, data: { days: Math.min(MAX_DAYS, key.days + c.days) } });
    }
    res.json({ success: true, data: null });
  }),
);

licenseRoutes.delete(
  "/:id",
  asyncHandler(async (req, res) => {
    await prisma.licenseKey.deleteMany({ where: { id: req.params.id } });
    res.json({ success: true, data: null });
  }),
);
