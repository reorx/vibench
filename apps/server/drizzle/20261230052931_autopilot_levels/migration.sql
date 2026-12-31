CREATE TABLE `crd_settings` (
	`id` integer PRIMARY KEY,
	`day` text NOT NULL,
	`preferences` text DEFAULT '' NOT NULL,
	`preferences_by` text
);
--> statement-breakpoint
ALTER TABLE `coordinator_config_rewrite` ADD `hours_remaining` text;--> statement-breakpoint
ALTER TABLE `crd_coordinators` ADD `autopilot_level` text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE `crd_coordinators` ADD `autopilot_manual` text;--> statement-breakpoint
ALTER TABLE `crd_coordinators` ADD `autopilot_run` text;--> statement-breakpoint
ALTER TABLE `crd_reviews` ADD `deputy` text;--> statement-breakpoint
ALTER TABLE `crd_coordinators` DROP COLUMN `autopilot_since`;--> statement-breakpoint
ALTER TABLE `crd_coordinators` DROP COLUMN `autopilot_review_minutes`;