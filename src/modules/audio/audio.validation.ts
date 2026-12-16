import { z } from "zod";

const optionalAdLinkUrl = z
  .string()
  .trim()
  .url("adLinkUrl phai la URL hop le (vd: https://...)")
  .max(500)
  .optional()
  .or(z.literal("")); // chuoi rong = xoa link rieng

// Chuoi rong = xoa anh
const optionalAdImageUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => v === "" || /^https:\/\/\S+$/.test(v), "adImageUrl phai la link https://")
  .optional();

export const createAudioSchema = z.object({
  title: z
    .string()
    .trim()
    .max(255)
    .optional()
    .or(z.literal("").transform(() => undefined)),
  description: z.string().max(2000).optional(),
  adLinkUrl: optionalAdLinkUrl,
  adImageUrl: optionalAdImageUrl,
  seriesId: z.string().max(191).optional(),
});

export const updateAudioSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).optional(),
  adLinkUrl: optionalAdLinkUrl,
  adImageUrl: optionalAdImageUrl,
  seriesId: z.string().max(191).optional(),
});

export type CreateAudioInput = z.infer<typeof createAudioSchema>;
export type UpdateAudioInput = z.infer<typeof updateAudioSchema>;
