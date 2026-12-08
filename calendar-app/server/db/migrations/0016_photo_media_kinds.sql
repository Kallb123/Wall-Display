ALTER TABLE `photo_assets` ADD `kind` text DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE `photo_assets` ADD `duration_ms` integer;--> statement-breakpoint
ALTER TABLE `photo_assets` ADD `version` text;--> statement-breakpoint
ALTER TABLE `photo_assets` ADD `unplayable` text;--> statement-breakpoint
ALTER TABLE `photo_history` ADD `kind` text DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE `photo_history` ADD `duration_ms` integer;