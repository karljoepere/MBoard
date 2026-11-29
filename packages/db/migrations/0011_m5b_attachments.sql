-- Composite keys targeted by the owner+vehicle link FKs below (additive; id is already unique).
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id");--> statement-breakpoint
CREATE TABLE "action_item_attachments" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"action_item_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "action_item_attachments_pk" PRIMARY KEY("attachment_id","action_item_id")
);
--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"display_name" text NOT NULL,
	"media_type" text NOT NULL,
	"kind" text NOT NULL,
	"byte_size" integer NOT NULL,
	"sha256" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachments_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "attachments_owner_vehicle_id_unique" UNIQUE("owner_id","vehicle_id","id"),
	CONSTRAINT "attachments_storage_key_uuid" CHECK ("attachments"."storage_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "attachments_display_name_valid" CHECK (length("attachments"."display_name") between 5 and 120 and "attachments"."display_name" = btrim("attachments"."display_name") and "attachments"."display_name" !~ '[[:cntrl:]/\\]'),
	CONSTRAINT "attachments_media_type_allowed" CHECK ("attachments"."media_type" in ('application/pdf', 'image/webp')),
	CONSTRAINT "attachments_kind_matches_media_type" CHECK (("attachments"."kind" = 'document' and "attachments"."media_type" = 'application/pdf') or ("attachments"."kind" = 'image' and "attachments"."media_type" = 'image/webp')),
	CONSTRAINT "attachments_byte_size_valid" CHECK ("attachments"."byte_size" between 1 and 20971520),
	CONSTRAINT "attachments_sha256_valid" CHECK ("attachments"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "expense_attachments" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_attachments_pk" PRIMARY KEY("attachment_id","expense_id")
);
--> statement-breakpoint
CREATE TABLE "service_event_attachments" (
	"owner_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"service_event_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_event_attachments_pk" PRIMARY KEY("attachment_id","service_event_id")
);
--> statement-breakpoint
ALTER TABLE "action_item_attachments" ADD CONSTRAINT "action_item_attachments_attachment_fk" FOREIGN KEY ("owner_id","vehicle_id","attachment_id") REFERENCES "public"."attachments"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_item_attachments" ADD CONSTRAINT "action_item_attachments_action_item_fk" FOREIGN KEY ("owner_id","vehicle_id","action_item_id") REFERENCES "public"."action_items"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_owner_vehicle_fk" FOREIGN KEY ("owner_id","vehicle_id") REFERENCES "public"."vehicles"("owner_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_attachments" ADD CONSTRAINT "expense_attachments_attachment_fk" FOREIGN KEY ("owner_id","vehicle_id","attachment_id") REFERENCES "public"."attachments"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_attachments" ADD CONSTRAINT "expense_attachments_expense_fk" FOREIGN KEY ("owner_id","vehicle_id","expense_id") REFERENCES "public"."expenses"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_event_attachments" ADD CONSTRAINT "service_event_attachments_attachment_fk" FOREIGN KEY ("owner_id","vehicle_id","attachment_id") REFERENCES "public"."attachments"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_event_attachments" ADD CONSTRAINT "service_event_attachments_event_fk" FOREIGN KEY ("owner_id","vehicle_id","service_event_id") REFERENCES "public"."service_events"("owner_id","vehicle_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_item_attachments_target_idx" ON "action_item_attachments" USING btree ("owner_id","vehicle_id","action_item_id");--> statement-breakpoint
CREATE INDEX "attachments_owner_idx" ON "attachments" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "expense_attachments_target_idx" ON "expense_attachments" USING btree ("owner_id","vehicle_id","expense_id");--> statement-breakpoint
CREATE INDEX "service_event_attachments_target_idx" ON "service_event_attachments" USING btree ("owner_id","vehicle_id","service_event_id");--> statement-breakpoint
DO $$
DECLARE
	table_name text;
BEGIN
	FOREACH table_name IN ARRAY ARRAY[
		'attachments',
		'service_event_attachments',
		'expense_attachments',
		'action_item_attachments'
	]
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
			-- Attachment rows are immutable: no UPDATE. Links are inserted and deleted only.
			EXECUTE format('GRANT SELECT, INSERT, DELETE ON attachments, service_event_attachments, expense_attachments, action_item_attachments TO %I', role_name);
		END IF;
	END LOOP;
	-- The worker has no attachment responsibility and receives no grant.
	FOREACH role_name IN ARRAY ARRAY['mboard_worker', 'mboard_test_worker']
	LOOP
		IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
			EXECUTE format('REVOKE ALL ON attachments, service_event_attachments, expense_attachments, action_item_attachments FROM %I', role_name);
		END IF;
	END LOOP;
END $$;
