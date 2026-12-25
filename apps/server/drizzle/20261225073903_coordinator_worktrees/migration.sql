CREATE TABLE `crd_worktree_uses` (
	`device_id` text NOT NULL,
	`repo_path` text NOT NULL,
	`worktree` text NOT NULL,
	`coordinator_id` text NOT NULL,
	`worker` text NOT NULL,
	`how` text NOT NULL,
	`at` text NOT NULL,
	CONSTRAINT `crd_worktree_uses_pk` PRIMARY KEY(`device_id`, `repo_path`, `worktree`, `coordinator_id`, `worker`, `how`)
);
--> statement-breakpoint
CREATE TABLE `crd_worktrees` (
	`device_id` text NOT NULL,
	`repo_path` text NOT NULL,
	`name` text NOT NULL,
	`coordinator_id` text NOT NULL,
	`created_by` text NOT NULL,
	`adopted` integer NOT NULL,
	`task` integer,
	`path` text NOT NULL,
	`branch` text NOT NULL,
	`target` text NOT NULL,
	`base_commit` text NOT NULL,
	`created_at` text NOT NULL,
	`recycled_at` text,
	`recycled_by` text,
	`branch_deleted` integer,
	`preserved_path` text,
	`observation` text,
	`observed_at` text,
	`idle_noticed_at` text,
	`problem` text,
	CONSTRAINT `crd_worktrees_pk` PRIMARY KEY(`device_id`, `repo_path`, `name`)
);
--> statement-breakpoint
ALTER TABLE `crd_workers` ADD `worktree` text;--> statement-breakpoint
CREATE INDEX `crd_worktree_uses_worker` ON `crd_worktree_uses` (`coordinator_id`,`worker`);