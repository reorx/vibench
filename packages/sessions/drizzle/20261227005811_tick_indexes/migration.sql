DROP INDEX `as_sessions_recovering`;--> statement-breakpoint
CREATE INDEX `as_sessions_recovering` ON `as_sessions` (`device_id`,`recovering`) WHERE recovering IS NOT NULL;--> statement-breakpoint
CREATE INDEX `as_sessions_status` ON `as_sessions` (`status`);--> statement-breakpoint
CREATE INDEX `as_sessions_usage` ON `as_sessions` (`id`) WHERE usage IS NOT NULL;--> statement-breakpoint
CREATE INDEX `as_sessions_dead` ON `as_sessions` (`id`) WHERE dead = 1;--> statement-breakpoint
CREATE INDEX `as_sessions_offline` ON `as_sessions` (`id`) WHERE offline IS NOT NULL;
