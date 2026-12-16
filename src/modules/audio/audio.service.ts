import { AudioStatus, Prisma, Role } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { ApiError } from "../../utils/ApiError";
import {
  deleteAudioFromR2,
  getAudioPlaybackUrl,
  readAudioDurationSec,
  uploadAudioToR2,
} from "../storage/storage.service";
import { CreateAudioInput, UpdateAudioInput } from "./audio.validation";
import { AudioResponseDto, toAudioResponse } from "./audio.mapper";

interface RequesterContext {
  accountId: string;
  role: Role;
}

function assertCanModify(
  audioOwnerId: string,
  requester: RequesterContext,
): void {
  if (requester.role === Role.SUPER_ADMIN) return;
  if (audioOwnerId !== requester.accountId) {
    throw ApiError.forbidden(
      "Ban chi co the thao tac tren audio cua chinh minh",
    );
  }
}

async function createAudioWithAutoTitle(params: {
  input: CreateAudioInput;
  ownerId: string;
  fileMeta: {
    fileKey: string;
    originalFileName: string;
    mimeType: string;
    fileSize: number;
    durationSec: number;
    status: AudioStatus;
  };
}) {
  const run = () =>
    prisma.$transaction(
      async (tx) => {
        let title = params.input.title;

        if (!title) {
          const audios = await tx.audio.findMany({
            where: {
              ownerId: params.ownerId,
              title: { startsWith: "Audio Không Quảng Cáo " },
            },
            select: { title: true },
          });

          const maxNum = audios.reduce((max, a) => {
            const match = a.title.match(/Audio Không Quảng Cáo (\d+)$/);
            const num = match ? parseInt(match[1], 10) : 0;
            return Math.max(max, num);
          }, 0);

          title = `Audio Không Quảng Cáo ${maxNum + 1}`;
        }

        return tx.audio.create({
          data: {
            title,
            description: params.input.description ?? null,
            adLinkUrl: params.input.adLinkUrl || null,
            adImageUrl: params.input.adImageUrl || null,
            seriesId: params.input.seriesId || null,
            fileKey: params.fileMeta.fileKey,
            originalFileName: params.fileMeta.originalFileName,
            mimeType: params.fileMeta.mimeType,
            fileSize: params.fileMeta.fileSize,
            durationSec: params.fileMeta.durationSec,
            status: params.fileMeta.status,
            ownerId: params.ownerId,
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

  try {
    return await run();
  } catch (err) {
    // Loi P2034: transaction conflict do Serializable isolation (2 request tao dong thoi)
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2034"
    ) {
      return run();
    }
    throw err;
  }
}

// Admin chi duoc xep audio vao seri cua minh
async function assertCanUseSeries(seriesId: string, accountId: string) {
  const [series, account] = await Promise.all([
    prisma.series.findUnique({ where: { id: seriesId } }),
    prisma.account.findUnique({ where: { id: accountId } }),
  ]);
  if (!series) throw ApiError.badRequest("Seri khong ton tai");
  if (account?.role !== "SUPER_ADMIN" && series.ownerId !== accountId) {
    throw ApiError.badRequest("Ban khong co quyen voi seri nay");
  }
}

export async function createAudio(params: {
  input: CreateAudioInput;
  ownerId: string;
  file: Express.Multer.File;
}): Promise<AudioResponseDto> {
  if (params.input.seriesId) {
    await assertCanUseSeries(params.input.seriesId, params.ownerId);
  }

  const durationSec = await readAudioDurationSec({
    buffer: params.file.buffer,
    mimeType: params.file.mimetype,
  });

  const { fileKey } = await uploadAudioToR2({
    buffer: params.file.buffer,
    originalFileName: params.file.originalname,
    mimeType: params.file.mimetype,
  });

  const audio = await createAudioWithAutoTitle({
    input: params.input,
    ownerId: params.ownerId,
    fileMeta: {
      fileKey,
      originalFileName: params.file.originalname,
      mimeType: params.file.mimetype,
      fileSize: params.file.size,
      durationSec: durationSec ?? 0,
      status: durationSec !== null ? AudioStatus.READY : AudioStatus.FAILED,
    },
  });

  return toAudioResponse(audio);
}

export async function updateAudio(params: {
  audioId: string;
  input: UpdateAudioInput;
  requester: RequesterContext;
}): Promise<AudioResponseDto> {
  const audio = await prisma.audio.findUnique({
    where: { id: params.audioId },
  });
  if (!audio) {
    throw ApiError.notFound("Audio khong ton tai");
  }
  assertCanModify(audio.ownerId, params.requester);
  if (params.input.seriesId && params.input.seriesId !== audio.seriesId) {
    await assertCanUseSeries(params.input.seriesId, params.requester.accountId);
  }

  const updated = await prisma.audio.update({
    where: { id: params.audioId },
    data: {
      title: params.input.title ?? undefined,
      description: params.input.description ?? undefined,
      adLinkUrl:
        params.input.adLinkUrl === "" ? null : params.input.adLinkUrl,
      adImageUrl:
        params.input.adImageUrl === "" ? null : params.input.adImageUrl,
      seriesId: params.input.seriesId === "" ? null : params.input.seriesId,
    },
  });

  return toAudioResponse(updated);
}

export async function deleteAudio(params: {
  audioId: string;
  requester: RequesterContext;
}) {
  const audio = await prisma.audio.findUnique({
    where: { id: params.audioId },
  });
  if (!audio) {
    throw ApiError.notFound("Audio khong ton tai");
  }
  assertCanModify(audio.ownerId, params.requester);

  await deleteAudioFromR2(audio.fileKey);
  await prisma.audio.delete({ where: { id: params.audioId } });

  return { id: params.audioId };
}

export async function listMyAudios(
  ownerId: string,
): Promise<AudioResponseDto[]> {
  const audios = await prisma.audio.findMany({
    where: { ownerId },
    orderBy: { createdAt: "desc" },
  });
  return audios.map((audio) => toAudioResponse(audio));
}

export async function getAudioDetailForOwner(
  audioId: string,
  requester: RequesterContext,
): Promise<AudioResponseDto> {
  const audio = await prisma.audio.findUnique({ where: { id: audioId } });
  if (!audio) {
    throw ApiError.notFound("Audio khong ton tai");
  }
  assertCanModify(audio.ownerId, requester);

  const playbackUrl = await getAudioPlaybackUrl(audio.fileKey);
  return toAudioResponse(audio, playbackUrl);
}
