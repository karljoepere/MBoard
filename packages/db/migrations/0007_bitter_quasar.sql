ALTER TABLE "bmw_vehicle_links" DROP CONSTRAINT "bmw_vehicle_links_owner_connection_fk";
--> statement-breakpoint
ALTER TABLE "telemetry_samples" DROP CONSTRAINT "telemetry_samples_owner_connection_fk";
--> statement-breakpoint
ALTER TABLE "bmw_connections" ADD CONSTRAINT "bmw_connections_owner_id_mode_unique" UNIQUE("owner_id","id","provider_mode");--> statement-breakpoint
ALTER TABLE "bmw_vehicle_links" ADD CONSTRAINT "bmw_vehicle_links_owner_connection_mode_fk" FOREIGN KEY ("owner_id","connection_id","provider_mode") REFERENCES "public"."bmw_connections"("owner_id","id","provider_mode") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_owner_connection_mode_fk" FOREIGN KEY ("owner_id","connection_id","provider_mode") REFERENCES "public"."bmw_connections"("owner_id","id","provider_mode") ON DELETE restrict ON UPDATE no action;
