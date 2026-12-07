CREATE TABLE "gallery_album_photos" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"album_id" uuid NOT NULL,
	"photo_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_album_photos_pk" PRIMARY KEY("album_id","photo_id"),
	CONSTRAINT "gallery_album_photos_owner_vehicle_unique" UNIQUE("owner_id","vehicle_id","album_id","photo_id")
);
--> statement-breakpoint
CREATE TABLE "gallery_albums" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"name" text NOT NULL,
	"cover_photo_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_albums_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "gallery_albums_name_valid" CHECK (length("gallery_albums"."name") between 1 and 60 and "gallery_albums"."name" = btrim("gallery_albums"."name") and "gallery_albums"."name" !~ '[[:cntrl:]]')
);
--> statement-breakpoint
CREATE TABLE "gallery_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"thumbnail_storage_key" text NOT NULL,
	"byte_size" integer NOT NULL,
	"thumbnail_byte_size" integer NOT NULL,
	"sha256" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"thumbnail_width" integer NOT NULL,
	"thumbnail_height" integer NOT NULL,
	"caption" text,
	"taken_local" timestamp,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_photos_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "gallery_photos_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "gallery_photos_thumbnail_storage_key_unique" UNIQUE("thumbnail_storage_key"),
	CONSTRAINT "gallery_photos_storage_keys_valid" CHECK ("gallery_photos"."storage_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and "gallery_photos"."thumbnail_storage_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and "gallery_photos"."storage_key" <> "gallery_photos"."thumbnail_storage_key"),
	CONSTRAINT "gallery_photos_byte_sizes_valid" CHECK ("gallery_photos"."byte_size" between 1 and 20971520 and "gallery_photos"."thumbnail_byte_size" between 1 and 20971520),
	CONSTRAINT "gallery_photos_sha256_valid" CHECK ("gallery_photos"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "gallery_photos_dimensions_valid" CHECK ("gallery_photos"."width" > 0 and "gallery_photos"."height" > 0 and "gallery_photos"."thumbnail_width" > 0 and "gallery_photos"."thumbnail_height" > 0),
	CONSTRAINT "gallery_photos_caption_valid" CHECK ("gallery_photos"."caption" is null or (length("gallery_photos"."caption") between 1 and 200 and "gallery_photos"."caption" = btrim("gallery_photos"."caption") and "gallery_photos"."caption" !~ '[[:cntrl:]]')),
	CONSTRAINT "gallery_photos_taken_local_plausible" CHECK ("gallery_photos"."taken_local" is null or "gallery_photos"."taken_local" >= timestamp '1990-01-01 00:00:00')
);
--> statement-breakpoint
ALTER TABLE "gallery_album_photos" ADD CONSTRAINT "gallery_album_photos_album_fk" FOREIGN KEY ("owner_id","vehicle_id","album_id") REFERENCES "public"."gallery_albums"("owner_id","vehicle_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_album_photos" ADD CONSTRAINT "gallery_album_photos_photo_fk" FOREIGN KEY ("owner_id","vehicle_id","photo_id") REFERENCES "public"."gallery_photos"("owner_id","vehicle_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_albums" ADD CONSTRAINT "gallery_albums_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_albums" ADD CONSTRAINT "gallery_albums_cover_in_album_fk" FOREIGN KEY ("owner_id","vehicle_id","id","cover_photo_id") REFERENCES "public"."gallery_album_photos"("owner_id","vehicle_id","album_id","photo_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_photos" ADD CONSTRAINT "gallery_photos_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gallery_album_photos_photo_idx" ON "gallery_album_photos" USING btree ("owner_id","vehicle_id","photo_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_albums_owner_vehicle_name_unique" ON "gallery_albums" USING btree ("owner_id","vehicle_id",lower("name"));--> statement-breakpoint
CREATE INDEX "gallery_photos_owner_idx" ON "gallery_photos" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "gallery_photos_owner_vehicle_idx" ON "gallery_photos" USING btree ("owner_id","vehicle_id");--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY['gallery_photos', 'gallery_albums', 'gallery_album_photos']
	LOOP
		EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
		EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
		EXECUTE format(
			'CREATE POLICY %I ON %I USING (owner_id = nullif(current_setting(''mboard.owner_id'', true), '''')::uuid) WITH CHECK (owner_id = nullif(current_setting(''mboard.owner_id'', true), '''')::uuid)',
			table_name || '_owner_policy',
			table_name
		);
	END LOOP;
END $$;--> statement-breakpoint
DO $$
DECLARE
	role_name text;
BEGIN
	FOREACH role_name IN ARRAY ARRAY['mboard_app', 'mboard_test_app']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			-- Captions, album names and covers change; links are inserted and deleted only.
			EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON gallery_photos, gallery_albums TO %I', role_name);
			EXECUTE format('GRANT SELECT, INSERT, DELETE ON gallery_album_photos TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no gallery responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON gallery_photos, gallery_albums, gallery_album_photos FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
