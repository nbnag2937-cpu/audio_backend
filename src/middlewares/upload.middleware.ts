import multer from "multer";
import { ApiError } from "../utils/ApiError";

const ALLOWED_MIME_TYPES = new Set([
  "audio/mpeg", // .mp3
  "audio/mp4", // .m4a
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/flac",
]);

const MAX_FILE_SIZE_BYTES = 300 * 1024 * 1024; // 100MB

// Luu file tam trong RAM (buffer) roi upload thang len R2, khong ghi ra disk cua server
export const uploadAudioFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter: (_req, file, callback) => {
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      callback(
        ApiError.badRequest(
          `Dinh dang file khong duoc ho tro: ${file.mimetype}`,
        ),
      );
      return;
    }
    callback(null, true);
  },
}).single("audioFile");

// Anh san pham trong popup quang cao
export const uploadAdImageFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      callback(ApiError.badRequest("Chi nhan anh JPG, PNG hoac WEBP"));
      return;
    }
    callback(null, true);
  },
}).single("image");
