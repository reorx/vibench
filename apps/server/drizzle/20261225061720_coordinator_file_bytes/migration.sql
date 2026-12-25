-- The same content once, however many files have it (kb/plans/2026-12-25-db-growth/index.md): the bytes
-- move from coordinator_files to a table of their own, by their SHA-256.
CREATE TABLE `coordinator_file_bytes` (
	`sha256` text PRIMARY KEY,
	`bytes` blob NOT NULL
);
--> statement-breakpoint
CREATE INDEX `coordinator_files_sha256` ON `coordinator_files` (`sha256`);--> statement-breakpoint
INSERT INTO `coordinator_file_bytes` (`sha256`, `bytes`)
SELECT `sha256`, `bytes` FROM `coordinator_files`
WHERE `id` IN (SELECT min(`id`) FROM `coordinator_files` GROUP BY `sha256`);--> statement-breakpoint
-- Every file must find its own bytes there: when one does not, the CHECK fails and the whole migration
-- is rolled back (src/db/client.ts).
CREATE TABLE `__file_bytes_check` (`ok` integer CHECK (`ok` = 1));--> statement-breakpoint
INSERT INTO `__file_bytes_check`
SELECT (SELECT count(*) FROM `coordinator_files`) = (
  SELECT count(*) FROM `coordinator_files` f JOIN `coordinator_file_bytes` b ON b.`sha256` = f.`sha256`
  WHERE b.`bytes` = f.`bytes`);--> statement-breakpoint
DROP TABLE `__file_bytes_check`;--> statement-breakpoint
ALTER TABLE `coordinator_files` DROP COLUMN `bytes`;
