CREATE TABLE `notification_sounds` (
	`id` text PRIMARY KEY,
	`userId` text NOT NULL,
	`name` text NOT NULL,
	`durationMs` integer NOT NULL,
	`wav` blob NOT NULL,
	`createdAt` text NOT NULL,
	CONSTRAINT `fk_notification_sounds_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `notification_sounds_user` ON `notification_sounds` (`userId`);