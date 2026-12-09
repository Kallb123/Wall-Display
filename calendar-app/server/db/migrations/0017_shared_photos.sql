CREATE TABLE `shared_photos` (
	`id` text PRIMARY KEY NOT NULL,
	`bytes` integer NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`orientation` text NOT NULL,
	`taken_at` integer,
	`caption` text,
	`shared_at` integer NOT NULL,
	`display_id` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `shared_photos_shared_at_idx` ON `shared_photos` (`shared_at`);