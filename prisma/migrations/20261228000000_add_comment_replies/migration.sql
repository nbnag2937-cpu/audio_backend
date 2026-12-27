ALTER TABLE `comments` ADD COLUMN `parentId` VARCHAR(191) NULL;
CREATE INDEX `comments_parentId_idx` ON `comments`(`parentId`);
ALTER TABLE `comments` ADD CONSTRAINT `comments_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `comments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
