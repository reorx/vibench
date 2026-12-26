ALTER TABLE `crd_artifacts` ADD `opened_at` text;--> statement-breakpoint
ALTER TABLE `crd_artifacts` ADD `check_listed_at` text;--> statement-breakpoint
ALTER TABLE `crd_coordinators` ADD `file_checked_at` text;--> statement-breakpoint
-- What was submitted before this update counts as seen: nobody knows what the user opened until now. The time of its
-- own submission, which no real opening has.
UPDATE `crd_artifacts` SET `opened_at` = `created_at`;
