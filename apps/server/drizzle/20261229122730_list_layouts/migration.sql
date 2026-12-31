CREATE TABLE `list_layouts` (
	`userId` text PRIMARY KEY,
	`pinned` text NOT NULL,
	`projects` text NOT NULL,
	`updatedAt` text NOT NULL,
	CONSTRAINT `fk_list_layouts_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
