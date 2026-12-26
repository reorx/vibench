CREATE INDEX `as_commands_word` ON `as_commands` (`session_id`,`kind`,`state`,`key`,`created_at`);--> statement-breakpoint
CREATE INDEX `crd_entries_told` ON `crd_entries` (`input_session`,`coordinator_id`,`kind`,`rejected`,`seq`);--> statement-breakpoint
CREATE INDEX `crd_entries_said` ON `crd_entries` (`coordinator_id`,`kind`,`from`,`seq`,`session_id`,`turn`);