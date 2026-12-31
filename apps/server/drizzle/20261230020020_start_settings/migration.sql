CREATE TABLE `start_settings` (
	`userId` text PRIMARY KEY,
	`dateName` integer NOT NULL,
	`updatedAt` text NOT NULL,
	CONSTRAINT `fk_start_settings_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
