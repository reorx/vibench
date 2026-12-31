CREATE TABLE `crd_deputy_preferences` (
	`n` integer PRIMARY KEY,
	`text` text NOT NULL,
	`by` text NOT NULL,
	`coordinator_id` text,
	`question` integer,
	`at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `crd_questions` ADD `feedback` text;--> statement-breakpoint
ALTER TABLE `crd_settings` ADD `deputy_always` integer DEFAULT false NOT NULL;
--> statement-breakpoint
INSERT INTO crd_deputy_preferences (n, text, "by", coordinator_id, at)
SELECT 1, preferences, coalesce(json_extract(preferences_by, '$.by'), 'user'),
       json_extract(preferences_by, '$.coordinatorId'),
       coalesce(json_extract(preferences_by, '$.at'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM crd_settings;
