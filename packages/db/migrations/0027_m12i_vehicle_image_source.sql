-- Milestone 12i (ADR-033): where a car's picture came from, BMW's CarData archive or the owner.
-- Additive: one column with the existing type, one check. The table keeps its row security, policy
-- and grants (the web role may read, add and delete rows, never update them; the worker has none).
ALTER TABLE "factory_attachments" ADD COLUMN "image_source" "factory_source";--> statement-breakpoint
ALTER TABLE "factory_attachments" ADD CONSTRAINT "factory_attachments_image_source_valid" CHECK ("factory_attachments"."image_source" is null or ("factory_attachments"."role" = 'vehicle_image' and "factory_attachments"."image_source" in ('cardata_archive', 'owner')));--> statement-breakpoint
-- Every picture so far came from the archive. It is no change of the picture itself. An empty value
-- means the same, so a version before this one can still import a picture after a rollback.
UPDATE "factory_attachments" SET "image_source" = 'cardata_archive' WHERE "role" = 'vehicle_image';
