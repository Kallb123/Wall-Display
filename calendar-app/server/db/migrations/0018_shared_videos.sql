ALTER TABLE `shared_photos` ADD `kind` text DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE `shared_photos` ADD `duration_ms` integer;