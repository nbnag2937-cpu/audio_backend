import express, { Express } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";

import authRoutes from "./modules/auth/auth.routes";
import audioRoutes from "./modules/audio/audio.routes";
import superAdminRoutes from "./modules/superAdmin/superAdmin.routes";
import publicRoutes from "./modules/public/public.routes";
import unlockRoutes from "./modules/unlock/unlock.routes";
import ogPreviewRoutes from "./modules/ogPreview/ogPreview.routes";
import {
  categoryRoutes,
  publicCatalogRoutes,
  seriesRoutes,
} from "./modules/catalog/catalog.routes";
import { commentRoutes, publicCommentRoutes } from "./modules/comment/comment.routes";
import { licenseCheckRoutes, licenseRoutes } from "./modules/license/license.routes";
import { adDefaultRoutes } from "./modules/adDefault/adDefault";
import {
  errorMiddleware,
  notFoundMiddleware,
} from "./middlewares/error.middleware";
import { env } from "./config/env";

export function createApp(): Express {
  const app = express();

  // Dung sau proxy Railway: lay dung IP nguoi dung (chong spam binh luan)
  app.set("trust proxy", 1);

  app.use(helmet());
  app.use(cors());
  app.use(express.json());
  app.use(morgan(env.nodeEnv === "development" ? "dev" : "combined"));

  app.get("/health", (_req, res) => {
    res.status(200).json({ success: true, message: "OK" });
  });

  // ADMIN + SUPER_ADMIN dang nhap
  app.use("/api/auth", authRoutes);

  // CRUD audio - dung chung cho ADMIN va SUPER_ADMIN (phan quyen xu ly trong service)
  app.use("/api/audios", audioRoutes);

  // Rieng cho SUPER_ADMIN: quan ly admin, xem toan bo audio/thong ke
  app.use("/api/super-admin", superAdminRoutes);

  // Khong can dang nhap - danh cho USER nghe nhac
  app.use("/api/public", publicRoutes);
  app.use("/api/public", publicCatalogRoutes);
  app.use("/api/public", publicCommentRoutes);
  app.use("/api/comments", commentRoutes);

  // Danh muc va seri truyen
  app.use("/api/categories", categoryRoutes);
  app.use("/api/series", seriesRoutes);
  app.use("/api/ad-default", adDefaultRoutes);

  // Ma khoa phan mem Lixi: /api/licenses cho SUPER_ADMIN, /v1/kiem-tra cho phan mem goi
  app.use("/api/licenses", licenseRoutes);
  app.use("/v1", licenseCheckRoutes);

  // Co che mo khoa nghe nhac bang quang cao trong ngay
  app.use("/api/unlock", unlockRoutes);

  // Lay anh preview (og:image) tu link Shopee
  app.use("/api/og-preview", ogPreviewRoutes);

  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}
