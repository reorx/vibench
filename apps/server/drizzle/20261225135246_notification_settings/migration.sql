CREATE TABLE `notification_settings` (
	`userId` text PRIMARY KEY,
	`settings` text NOT NULL,
	`updatedAt` text NOT NULL,
	CONSTRAINT `fk_notification_settings_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
