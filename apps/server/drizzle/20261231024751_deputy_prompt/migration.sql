CREATE TABLE `crd_deputy_prompts` (
	`n` integer PRIMARY KEY,
	`text` text NOT NULL,
	`by` text NOT NULL,
	`at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `crd_settings` ADD `deputy_prompt` integer;--> statement-breakpoint
ALTER TABLE `crd_worker_sessions` ADD `prompt` integer;