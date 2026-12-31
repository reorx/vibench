ALTER TABLE `crd_flags` ADD `can_act_since` text;--> statement-breakpoint
ALTER TABLE `crd_flags` ADD `shelved_entry` integer;--> statement-breakpoint
ALTER TABLE `crd_flags` ADD `shelved_at` text;--> statement-breakpoint
UPDATE crd_flags SET can_act_since = coalesce(blocking_since, status_since)
WHERE status = 'open' AND blocking = 1;
