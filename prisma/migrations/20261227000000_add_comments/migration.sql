CREATE TABLE `comments` (
    `id` VARCHAR(191) NOT NULL,
    `audioId` VARCHAR(191) NOT NULL,
    `authorName` VARCHAR(50) NOT NULL,
    `content` VARCHAR(1000) NOT NULL,
    `ipHash` VARCHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `comments_audioId_createdAt_idx`(`audioId`, `createdAt`),
    INDEX `comments_ipHash_createdAt_idx`(`ipHash`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `comment_bans` (
    `id` VARCHAR(191) NOT NULL,
    `ownerId` VARCHAR(191) NOT NULL,
    `ipHash` VARCHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `comment_bans_ownerId_ipHash_key`(`ownerId`, `ipHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `comments` ADD CONSTRAINT `comments_audioId_fkey` FOREIGN KEY (`audioId`) REFERENCES `audios`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `comment_bans` ADD CONSTRAINT `comment_bans_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `accounts`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
