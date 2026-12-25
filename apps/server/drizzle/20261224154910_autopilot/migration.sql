ALTER TABLE `crd_coordinators` ADD `autopilot_since` text;--> statement-breakpoint
ALTER TABLE `crd_coordinators` ADD `autopilot_review_minutes` integer DEFAULT 30;--> statement-breakpoint
ALTER TABLE `crd_questions` ADD `deputy` text;--> statement-breakpoint
ALTER TABLE `crd_read_marks` ADD `deputy_seq` integer;--> statement-breakpoint
ALTER TABLE `crd_reviews` ADD `due_entry` integer;