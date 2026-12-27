CREATE TABLE `coordinator_config_rewrite` (
	`id` integer PRIMARY KEY,
	`remaining` text
);
--> statement-breakpoint
INSERT INTO `coordinator_config_rewrite` (`id`, `remaining`) VALUES (1, NULL);
--> statement-breakpoint
-- The settings the Coordinators hold: an effort now stands after a colon, "opus/high" → "opus:high", as the update does
-- in the files (domain/config-notation.ts). Each entry is {"text":…,"choice":…,"problem":…}, written in this order, and a
-- quote inside a string is escaped, so nothing else reads like this. "codex/high", which named no model and still names
-- none, is turned as well.
-- vibench:logs crd_coordinators
UPDATE `crd_coordinators` SET `preference` =
  replace(replace(replace(replace(replace(replace(replace(replace(
  replace(replace(replace(replace(replace(replace(replace(replace(`preference`,
  '/none","choice":', ':none","choice":'),
  '/None","choice":', ':None","choice":'),
  '/minimal","choice":', ':minimal","choice":'),
  '/Minimal","choice":', ':Minimal","choice":'),
  '/low","choice":', ':low","choice":'),
  '/Low","choice":', ':Low","choice":'),
  '/medium","choice":', ':medium","choice":'),
  '/Medium","choice":', ':Medium","choice":'),
  '/high","choice":', ':high","choice":'),
  '/High","choice":', ':High","choice":'),
  '/xhigh","choice":', ':xhigh","choice":'),
  '/Xhigh","choice":', ':Xhigh","choice":'),
  '/max","choice":', ':max","choice":'),
  '/Max","choice":', ':Max","choice":'),
  '/ultra","choice":', ':ultra","choice":'),
  '/Ultra","choice":', ':Ultra","choice":')
WHERE `preference` IS NOT NULL;
